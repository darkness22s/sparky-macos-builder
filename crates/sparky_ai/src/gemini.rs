use crate::provider::{CompletionOptions, EventStream, LlmProvider};
use crate::retry::send_with_retry;
use crate::types::{AssistantMessageEvent, Message, Role, ToolCall};
use async_trait::async_trait;
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use tokio_stream::wrappers::UnboundedReceiverStream;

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
        let mut contents = Vec::new();
        let mut system_instruction = None;

        for msg in messages {
            match &msg.role {
                Role::System => {
                    system_instruction = Some(json!({
                        "parts": [{ "text": msg.text() }]
                    }));
                }
                Role::User => {
                    contents.push(json!({
                        "role": "user",
                        "parts": [{ "text": msg.text() }]
                    }));
                }
                Role::Assistant => {
                    contents.push(json!({
                        "role": "model",
                        "parts": [{ "text": msg.text() }]
                    }));
                }
                Role::Tool => {
                    if let Some(res) = &msg.tool_result {
                        contents.push(json!({
                            "role": "user",
                            "parts": [{
                                "functionResponse": {
                                    "name": res.tool_call_id,
                                    "response": { "output": res.output }
                                }
                            }]
                        }));
                    }
                }
                Role::Custom(_) => {
                    contents.push(json!({
                        "role": "user",
                        "parts": [{ "text": msg.text() }]
                    }));
                }
            }
        }

        let mut body = json!({
            "contents": contents,
        });

        if let Some(sys) = system_instruction {
            body["systemInstruction"] = sys;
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
        let mut contents = Vec::new();
        let mut system_instruction = None;
        for msg in messages {
            match &msg.role {
                Role::System => {
                    system_instruction = Some(json!({ "parts": [{ "text": msg.text() }] }));
                }
                Role::User => contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": msg.text() }]
                })),
                Role::Assistant => {
                    let mut parts = Vec::new();
                    if !msg.text().is_empty() {
                        parts.push(json!({ "text": msg.text() }));
                    }
                    for call in msg.tool_calls.clone().unwrap_or_default() {
                        parts.push(json!({
                            "functionCall": { "name": call.name, "args": call.arguments }
                        }));
                    }
                    contents.push(json!({ "role": "model", "parts": parts }));
                }
                Role::Tool => {
                    if let Some(res) = &msg.tool_result {
                        contents.push(json!({
                            "role": "user",
                            "parts": [{
                                "functionResponse": {
                                    "name": res.tool_call_id,
                                    "response": { "output": res.output }
                                }
                            }]
                        }));
                    }
                }
                Role::Custom(_) => contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": msg.text() }]
                })),
            }
        }

        let mut body = json!({ "contents": contents });
        if let Some(system) = system_instruction {
            body["systemInstruction"] = system;
        }
        if !options.tools.is_empty() {
            body["tools"] = json!([{
                "functionDeclarations": options.tools.iter().map(|tool| json!({
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                })).collect::<Vec<_>>()
            }]);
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

        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let mut byte_stream = resp.bytes_stream();
        tokio::spawn(async move {
            let mut buffer = String::new();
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
                            if let Some(parts) =
                                value["candidates"][0]["content"]["parts"].as_array()
                            {
                                for part in parts {
                                    if let Some(text) = part["text"].as_str() {
                                        let _ = tx.send(AssistantMessageEvent::TextDelta(
                                            text.to_string(),
                                        ));
                                    }
                                    if let Some(call) = part["functionCall"].as_object() {
                                        let name = call
                                            .get("name")
                                            .and_then(Value::as_str)
                                            .unwrap_or("")
                                            .to_string();
                                        let arguments =
                                            call.get("args").cloned().unwrap_or_else(|| json!({}));
                                        let _ = tx.send(AssistantMessageEvent::ToolCallDelta {
                                            id: name.clone(),
                                            name,
                                            arguments_delta: arguments.to_string(),
                                        });
                                    }
                                }
                            }
                            if value["candidates"][0]["finishReason"].is_string() {
                                let _ = tx.send(AssistantMessageEvent::Done { usage: None });
                                done_sent = true;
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
