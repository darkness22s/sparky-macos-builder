use crate::formatting::{anthropic_messages, anthropic_tools};
use crate::provider::{CompletionOptions, EventStream, LlmProvider};
use crate::retry::send_with_retry;
use crate::stream_parser;
use crate::types::{Message, ToolCall};
use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Value};

pub struct AnthropicProvider {
    api_key: String,
    base_url: String,
    client: Client,
}

impl AnthropicProvider {
    pub fn new(api_key: impl Into<String>, base_url: Option<String>) -> Self {
        Self {
            api_key: api_key.into(),
            base_url: base_url.unwrap_or_else(|| "https://api.anthropic.com/v1".to_string()),
            client: Client::new(),
        }
    }
}

#[async_trait]
impl LlmProvider for AnthropicProvider {
    fn provider_name(&self) -> &str {
        "anthropic"
    }

    async fn complete(
        &self,
        messages: &[Message],
        options: &CompletionOptions,
    ) -> anyhow::Result<Message> {
        let (system_prompt, formatted_msgs) = anthropic_messages(messages);

        let mut body = json!({
            "model": options.model,
            "max_tokens": options.max_tokens.unwrap_or(sparky_config::DEFAULT_MAX_OUTPUT_TOKENS),
            "messages": formatted_msgs
        });

        if !system_prompt.is_empty() {
            body["system"] = json!(system_prompt);
        }

        if !options.tools.is_empty() {
            body["tools"] = json!(anthropic_tools(&options.tools));
        }

        let resp = send_with_retry("anthropic", || async {
            self.client
                .post(format!("{}/messages", self.base_url))
                .header("x-api-key", &self.api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await
        })
        .await?;

        if !resp.status().is_success() {
            let err = resp.text().await?;
            anyhow::bail!("Anthropic API error: {}", err);
        }

        let val: Value = resp.json().await?;
        let content_arr = val["content"].as_array();

        let mut text_buf = String::new();
        let mut tool_calls = Vec::new();

        if let Some(arr) = content_arr {
            for item in arr {
                if item["type"] == "text" {
                    if let Some(txt) = item["text"].as_str() {
                        text_buf.push_str(txt);
                    }
                } else if item["type"] == "tool_use" {
                    let id = item["id"].as_str().unwrap_or("").to_string();
                    let name = item["name"].as_str().unwrap_or("").to_string();
                    let input = item["input"].clone();
                    tool_calls.push(ToolCall {
                        id,
                        name,
                        arguments: input,
                    });
                }
            }
        }

        let mut msg = Message::assistant(
            text_buf,
            if tool_calls.is_empty() {
                None
            } else {
                Some(tool_calls)
            },
        );
        msg.provider = Some("anthropic".to_string());
        msg.model = Some(options.model.clone());
        Ok(msg)
    }

    async fn stream(
        &self,
        messages: &[Message],
        options: &CompletionOptions,
    ) -> anyhow::Result<EventStream> {
        let (system_prompt, formatted_msgs) = anthropic_messages(messages);

        let mut body = json!({
            "model": options.model,
            "max_tokens": options.max_tokens.unwrap_or(sparky_config::DEFAULT_MAX_OUTPUT_TOKENS),
            "messages": formatted_msgs,
            "stream": true,
        });
        if !system_prompt.is_empty() {
            body["system"] = json!(system_prompt);
        }
        if !options.tools.is_empty() {
            body["tools"] = json!(anthropic_tools(&options.tools));
        }

        let resp = send_with_retry("anthropic", || async {
            self.client
                .post(format!("{}/messages", self.base_url))
                .header("x-api-key", &self.api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await
        })
        .await?;
        if !resp.status().is_success() {
            let err = resp.text().await?;
            anyhow::bail!("Anthropic API error: {}", err);
        }

        Ok(stream_parser::anthropic(resp))
    }
}
