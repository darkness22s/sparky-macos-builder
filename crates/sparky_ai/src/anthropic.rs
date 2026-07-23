use crate::provider::{CompletionOptions, EventStream, LlmProvider};
use crate::retry::send_with_retry;
use crate::types::{AssistantMessageEvent, Message, Role, ToolCall};
use async_trait::async_trait;
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use tokio_stream::wrappers::UnboundedReceiverStream;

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
        let mut system_prompt = String::new();
        let mut formatted_msgs = Vec::new();

        for msg in messages {
            match &msg.role {
                Role::System => {
                    system_prompt.push_str(&msg.text());
                    system_prompt.push('\n');
                }
                Role::User => {
                    formatted_msgs.push(json!({
                        "role": "user",
                        "content": msg.text()
                    }));
                }
                Role::Assistant => {
                    formatted_msgs.push(json!({
                        "role": "assistant",
                        "content": msg.text()
                    }));
                }
                Role::Tool => {
                    if let Some(res) = &msg.tool_result {
                        formatted_msgs.push(json!({
                            "role": "user",
                            "content": [{
                                "type": "tool_result",
                                "tool_use_id": res.tool_call_id,
                                "content": res.output
                            }]
                        }));
                    }
                }
                Role::Custom(_) => {
                    formatted_msgs.push(json!({
                        "role": "user",
                        "content": msg.text()
                    }));
                }
            }
        }

        let mut body = json!({
            "model": options.model,
            "max_tokens": options.max_tokens.unwrap_or(4096),
            "messages": formatted_msgs
        });

        if !system_prompt.is_empty() {
            body["system"] = json!(system_prompt.trim());
        }

        if !options.tools.is_empty() {
            let tools_json: Vec<Value> = options
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.parameters
                    })
                })
                .collect();
            body["tools"] = json!(tools_json);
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
        let mut system_prompt = String::new();
        let mut formatted_msgs = Vec::new();
        for msg in messages {
            match &msg.role {
                Role::System => {
                    system_prompt.push_str(&msg.text());
                    system_prompt.push('\n');
                }
                Role::User => formatted_msgs.push(json!({ "role": "user", "content": msg.text() })),
                Role::Assistant => {
                    let mut content = Vec::new();
                    if !msg.text().is_empty() {
                        content.push(json!({ "type": "text", "text": msg.text() }));
                    }
                    for call in msg.tool_calls.clone().unwrap_or_default() {
                        content.push(json!({
                            "type": "tool_use",
                            "id": call.id,
                            "name": call.name,
                            "input": call.arguments,
                        }));
                    }
                    formatted_msgs.push(json!({ "role": "assistant", "content": content }));
                }
                Role::Tool => {
                    if let Some(res) = &msg.tool_result {
                        formatted_msgs.push(json!({
                            "role": "user",
                            "content": [{
                                "type": "tool_result",
                                "tool_use_id": res.tool_call_id,
                                "content": res.output,
                                "is_error": res.is_error,
                            }]
                        }));
                    }
                }
                Role::Custom(_) => {
                    formatted_msgs.push(json!({ "role": "user", "content": msg.text() }))
                }
            }
        }

        let mut body = json!({
            "model": options.model,
            "max_tokens": options.max_tokens.unwrap_or(4096),
            "messages": formatted_msgs,
            "stream": true,
        });
        if !system_prompt.is_empty() {
            body["system"] = json!(system_prompt.trim());
        }
        if !options.tools.is_empty() {
            body["tools"] = json!(options
                .tools
                .iter()
                .map(|tool| json!({
                    "name": tool.name,
                    "description": tool.description,
                    "input_schema": tool.parameters,
                }))
                .collect::<Vec<_>>());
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

        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let mut byte_stream = resp.bytes_stream();
        tokio::spawn(async move {
            let mut buffer = String::new();
            let mut tool_blocks: Vec<(String, String)> = Vec::new();
            let mut done_sent = false;
            while let Some(chunk_result) = byte_stream.next().await {
                match chunk_result {
                    Ok(bytes) => {
                        buffer.push_str(&String::from_utf8_lossy(&bytes));
                        while let Some(line_end) = buffer.find('\n') {
                            let line = buffer[..line_end].trim().to_string();
                            buffer = buffer[line_end + 1..].to_string();
                            let Some(data) = line.strip_prefix("data: ") else {
                                continue;
                            };
                            let Ok(value) = serde_json::from_str::<Value>(data) else {
                                continue;
                            };
                            match value["type"].as_str().unwrap_or("") {
                                "content_block_start" => {
                                    if value["content_block"]["type"] == "tool_use" {
                                        let index = value["index"].as_u64().unwrap_or(0) as usize;
                                        while tool_blocks.len() <= index {
                                            tool_blocks.push((String::new(), String::new()));
                                        }
                                        tool_blocks[index] = (
                                            value["content_block"]["id"]
                                                .as_str()
                                                .unwrap_or("")
                                                .to_string(),
                                            value["content_block"]["name"]
                                                .as_str()
                                                .unwrap_or("")
                                                .to_string(),
                                        );
                                        let _ = tx.send(AssistantMessageEvent::ToolCallDelta {
                                            id: tool_blocks[index].0.clone(),
                                            name: tool_blocks[index].1.clone(),
                                            arguments_delta: String::new(),
                                        });
                                    }
                                }
                                "content_block_delta" => {
                                    if let Some(text) = value["delta"]["text"].as_str() {
                                        let _ = tx.send(AssistantMessageEvent::TextDelta(
                                            text.to_string(),
                                        ));
                                    }
                                    if let Some(thinking) = value["delta"]["thinking"].as_str() {
                                        let _ = tx.send(AssistantMessageEvent::ThinkingDelta(
                                            thinking.to_string(),
                                        ));
                                    }
                                    if let Some(arguments) = value["delta"]["partial_json"].as_str()
                                    {
                                        let index = value["index"].as_u64().unwrap_or(0) as usize;
                                        if let Some((id, name)) = tool_blocks.get(index) {
                                            let _ = tx.send(AssistantMessageEvent::ToolCallDelta {
                                                id: id.clone(),
                                                name: name.clone(),
                                                arguments_delta: arguments.to_string(),
                                            });
                                        }
                                    }
                                }
                                "message_stop" => {
                                    let _ = tx.send(AssistantMessageEvent::Done { usage: None });
                                    done_sent = true;
                                }
                                "error" => {
                                    let message = value["error"]["message"]
                                        .as_str()
                                        .unwrap_or("Anthropic streaming error")
                                        .to_string();
                                    let _ = tx.send(AssistantMessageEvent::Error(message));
                                    return;
                                }
                                _ => {}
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
