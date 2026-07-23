use crate::formatting::{gemini_messages, gemini_tools};
use crate::provider::{CompletionOptions, EventStream, LlmProvider};
use crate::retry::send_with_retry;
use crate::stream_parser;
use crate::types::{Message, ToolCall};
use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Value};

pub struct GeminiProvider {
    api_key: String,
    client: Client,
}

impl GeminiProvider {
    pub fn new(api_key: impl Into<String>) -> Self {
        Self {
            api_key: api_key.into(),
            client: Client::new(),
        }
    }
}

#[async_trait]
impl LlmProvider for GeminiProvider {
    fn provider_name(&self) -> &str {
        "gemini"
    }

    async fn complete(
        &self,
        messages: &[Message],
        options: &CompletionOptions,
    ) -> anyhow::Result<Message> {
        let (system_instruction, contents) = gemini_messages(messages);

        let mut body = json!({
            "contents": contents,
        });

        if let Some(sys) = system_instruction {
            body["systemInstruction"] = sys;
        }
        if !options.tools.is_empty() {
            body["tools"] = gemini_tools(&options.tools);
        }

        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
            options.model, self.api_key
        );

        let resp = send_with_retry("gemini", || async {
            self.client.post(&url).json(&body).send().await
        })
        .await?;
        if !resp.status().is_success() {
            let err = resp.text().await?;
            anyhow::bail!("Gemini API error: {}", err);
        }

        let val: Value = resp.json().await?;
        let candidates = val["candidates"].as_array();
        let mut text_buf = String::new();
        let mut tool_calls = Vec::new();

        if let Some(cands) = candidates {
            if let Some(parts) = cands[0]["content"]["parts"].as_array() {
                for part in parts {
                    if let Some(t) = part["text"].as_str() {
                        text_buf.push_str(t);
                    } else if let Some(fc) = part["functionCall"].as_object() {
                        let name = fc
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let args = fc.get("args").cloned().unwrap_or(json!({}));
                        tool_calls.push(ToolCall {
                            id: name.clone(),
                            name,
                            arguments: args,
                        });
                    }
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
        msg.provider = Some("gemini".to_string());
        msg.model = Some(options.model.clone());
        Ok(msg)
    }

    async fn stream(
        &self,
        messages: &[Message],
        options: &CompletionOptions,
    ) -> anyhow::Result<EventStream> {
        let (system_instruction, contents) = gemini_messages(messages);

        let mut body = json!({ "contents": contents });
        if let Some(system) = system_instruction {
            body["systemInstruction"] = system;
        }
        if !options.tools.is_empty() {
            body["tools"] = gemini_tools(&options.tools);
        }

        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:streamGenerateContent?alt=sse&key={}",
            options.model, self.api_key
        );
        let resp = send_with_retry("gemini", || async {
            self.client.post(&url).json(&body).send().await
        })
        .await?;
        if !resp.status().is_success() {
            let err = resp.text().await?;
            anyhow::bail!("Gemini API error: {}", err);
        }

        Ok(stream_parser::gemini(resp))
    }
}
