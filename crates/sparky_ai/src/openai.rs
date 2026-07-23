use crate::provider::{CompletionOptions, EventStream, LlmProvider};
use crate::retry::send_with_retry;
use crate::types::{AssistantMessageEvent, Message, Role, ToolCall};

use async_trait::async_trait;
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use tokio_stream::wrappers::UnboundedReceiverStream;

pub struct OpenAiProvider {
    api_key: String,
    base_url: String,
    client: Client,
}

impl OpenAiProvider {
    pub fn new(api_key: impl Into<String>, base_url: Option<String>) -> Self {
        Self {
            api_key: api_key.into(),
            base_url: base_url.unwrap_or_else(|| "https://api.openai.com/v1".to_string()),
            client: Client::new(),
        }
    }

    fn format_messages(&self, messages: &[Message]) -> Vec<Value> {
        let mut result = Vec::new();
        for msg in messages {
            match &msg.role {
                Role::System => {
                    result.push(json!({
                        "role": "system",
                        "content": msg.text()
                    }));
                }
                Role::User => {
                    result.push(json!({
                        "role": "user",
                        "content": msg.text()
                    }));
                }
                Role::Assistant => {
                    let mut obj = json!({
                        "role": "assistant",
                        "content": msg.text()
                    });
                    if let Some(tool_calls) = &msg.tool_calls {
                        let calls: Vec<Value> = tool_calls
                            .iter()
                            .map(|tc| {
                                json!({
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.name,
                                        "arguments": tc.arguments.to_string()
                                    }
                                })
                            })
                            .collect();
                        obj["tool_calls"] = json!(calls);
                    }
                    result.push(obj);
                }
                Role::Tool => {
                    if let Some(res) = &msg.tool_result {
                        result.push(json!({
                            "role": "tool",
                            "tool_call_id": res.tool_call_id,
                            "content": res.output
                        }));
                    }
                }
                Role::Custom(_) => {
                    result.push(json!({
                        "role": "user",
                        "content": msg.text()
                    }));
                }
            }
        }
        result
    }
}

#[async_trait]
impl LlmProvider for OpenAiProvider {
    fn provider_name(&self) -> &str {
        "openai"
    }

    async fn complete(
        &self,
        messages: &[Message],
        options: &CompletionOptions,
    ) -> anyhow::Result<Message> {
        let formatted = self.format_messages(messages);
        let mut body = json!({
            "model": options.model,
            "messages": formatted,
        });

        if let Some(temp) = options.temperature {
            body["temperature"] = json!(temp);
        }
        if let Some(max) = options.max_tokens {
            body["max_tokens"] = json!(max);
        }

        if !options.tools.is_empty() {
            let tools_json: Vec<Value> = options
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters
                        }
                    })
                })
                .collect();
            body["tools"] = json!(tools_json);
        }

        let resp = send_with_retry("openai", || async {
            let mut req = self
                .client
                .post(format!("{}/chat/completions", self.base_url))
                .json(&body);
            if !self.api_key.is_empty() {
                req = req.bearer_auth(&self.api_key);
            }
            req.send().await
        })
        .await?;
        if !resp.status().is_success() {
            let err_text = resp.text().await?;
            anyhow::bail!("OpenAI API error: {}", err_text);
        }

        let val: Value = resp.json().await?;
        let choice = &val["choices"][0]["message"];
        let content_str = choice["content"].as_str().unwrap_or("").to_string();

        let tool_calls = choice["tool_calls"].as_array().map(|arr| {
            arr.iter()
                .map(|tc| {
                    let id = tc["id"].as_str().unwrap_or("").to_string();
                    let name = tc["function"]["name"].as_str().unwrap_or("").to_string();
                    let args_str = tc["function"]["arguments"].as_str().unwrap_or("{}");
                    let args: Value = serde_json::from_str(args_str).unwrap_or(json!({}));
                    ToolCall {
                        id,
                        name,
                        arguments: args,
                    }
                })
                .collect()
        });

        let mut msg = Message::assistant(content_str, tool_calls);
        msg.provider = Some("openai".to_string());
        msg.model = Some(options.model.clone());
        Ok(msg)
    }

    async fn stream(
        &self,
        messages: &[Message],
        options: &CompletionOptions,
    ) -> anyhow::Result<EventStream> {
        let formatted = self.format_messages(messages);
        let mut body = json!({
            "model": options.model,
            "messages": formatted,
            "stream": true
        });

        if let Some(temp) = options.temperature {
            body["temperature"] = json!(temp);
        }
        if let Some(max) = options.max_tokens {
            body["max_tokens"] = json!(max);
        }

        if !options.tools.is_empty() {
            let tools_json: Vec<Value> = options
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters
                        }
                    })
                })
                .collect();
            body["tools"] = json!(tools_json);
        }

        let resp = send_with_retry("openai", || async {
            let mut req = self
                .client
                .post(format!("{}/chat/completions", self.base_url))
                .json(&body);
            if !self.api_key.is_empty() {
                req = req.bearer_auth(&self.api_key);
            }
            req.send().await
        })
        .await?;
        if !resp.status().is_success() {
            let err_text = resp.text().await?;
            anyhow::bail!("OpenAI API error: {}", err_text);
        }

        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let mut byte_stream = resp.bytes_stream();

        tokio::spawn(async move {
            let mut buffer = String::new();
            let mut tool_calls: Vec<(String, String)> = Vec::new();
            let mut done_sent = false;
            while let Some(chunk_res) = byte_stream.next().await {
                match chunk_res {
                    Ok(bytes) => {
                        buffer.push_str(&String::from_utf8_lossy(&bytes));
                        while let Some(line_end) = buffer.find('\n') {
                            let line = buffer[..line_end].trim().to_string();
                            buffer = buffer[line_end + 1..].to_string();

                            if let Some(data) = line.strip_prefix("data: ") {
                                if data == "[DONE]" {
                                    let _ = tx.send(AssistantMessageEvent::Done { usage: None });
                                    done_sent = true;
                                    break;
                                }
                                if let Ok(v) = serde_json::from_str::<Value>(data) {
                                    let delta = &v["choices"][0]["delta"];
                                    if let Some(text) = delta["content"].as_str() {
                                        let _ = tx.send(AssistantMessageEvent::TextDelta(
                                            text.to_string(),
                                        ));
                                    }
                                    if let Some(calls) = delta["tool_calls"].as_array() {
                                        for call in calls {
                                            let index =
                                                call["index"].as_u64().unwrap_or(0) as usize;
                                            while tool_calls.len() <= index {
                                                tool_calls.push((String::new(), String::new()));
                                            }
                                            if let Some(id) = call["id"].as_str() {
                                                tool_calls[index].0 = id.to_string();
                                            }
                                            if let Some(name) = call["function"]["name"].as_str() {
                                                tool_calls[index].1 = name.to_string();
                                            }
                                            let arguments_delta = call["function"]["arguments"]
                                                .as_str()
                                                .unwrap_or("")
                                                .to_string();
                                            let _ = tx.send(AssistantMessageEvent::ToolCallDelta {
                                                id: tool_calls[index].0.clone(),
                                                name: tool_calls[index].1.clone(),
                                                arguments_delta,
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Err(error) => {
                        let _ = tx.send(AssistantMessageEvent::Error(error.to_string()));
                        return;
                    }
                }
            }
            if !done_sent {
                let _ = tx.send(AssistantMessageEvent::Done { usage: None });
            }
        });

        Ok(Box::pin(UnboundedReceiverStream::new(rx)))
    }
}
