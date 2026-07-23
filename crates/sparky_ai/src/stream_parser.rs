use crate::provider::EventStream;
use crate::types::AssistantMessageEvent;
use futures::StreamExt;
use reqwest::Response;
use serde_json::Value;
use tokio_stream::wrappers::UnboundedReceiverStream;

#[derive(Default)]
struct SseDecoder {
    buffer: String,
}

impl SseDecoder {
    fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buffer.push_str(&String::from_utf8_lossy(bytes));
        let mut payloads = Vec::new();

        while let Some(line_end) = self.buffer.find('\n') {
            let line = self.buffer[..line_end].trim().to_string();
            self.buffer.drain(..=line_end);
            if let Some(data) = line.strip_prefix("data: ") {
                payloads.push(data.to_string());
            }
        }

        payloads
    }
}

pub(crate) fn openai(response: Response) -> EventStream {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let mut byte_stream = response.bytes_stream();

    tokio::spawn(async move {
        let mut decoder = SseDecoder::default();
        let mut tool_calls: Vec<(String, String)> = Vec::new();
        while let Some(chunk) = byte_stream.next().await {
            let bytes = match chunk {
                Ok(bytes) => bytes,
                Err(error) => {
                    let _ = tx.send(AssistantMessageEvent::Error(error.to_string()));
                    return;
                }
            };

            for data in decoder.push(&bytes) {
                if data == "[DONE]" {
                    let _ = tx.send(AssistantMessageEvent::Done { usage: None });
                    return;
                }
                let Ok(value) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                let delta = &value["choices"][0]["delta"];
                if let Some(text) = delta["content"].as_str() {
                    let _ = tx.send(AssistantMessageEvent::TextDelta(text.to_string()));
                }
                if let Some(calls) = delta["tool_calls"].as_array() {
                    for call in calls {
                        let index = call["index"].as_u64().unwrap_or(0) as usize;
                        while tool_calls.len() <= index {
                            tool_calls.push((String::new(), String::new()));
                        }
                        if let Some(id) = call["id"].as_str() {
                            tool_calls[index].0 = id.to_string();
                        }
                        if let Some(name) = call["function"]["name"].as_str() {
                            tool_calls[index].1 = name.to_string();
                        }
                        let _ = tx.send(AssistantMessageEvent::ToolCallDelta {
                            id: tool_calls[index].0.clone(),
                            name: tool_calls[index].1.clone(),
                            arguments_delta: call["function"]["arguments"]
                                .as_str()
                                .unwrap_or("")
                                .to_string(),
                        });
                    }
                }
            }
        }
        let _ = tx.send(AssistantMessageEvent::Done { usage: None });
    });

    Box::pin(UnboundedReceiverStream::new(rx))
}

pub(crate) fn anthropic(response: Response) -> EventStream {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let mut byte_stream = response.bytes_stream();

    tokio::spawn(async move {
        let mut decoder = SseDecoder::default();
        let mut tool_blocks: Vec<(String, String)> = Vec::new();
        while let Some(chunk) = byte_stream.next().await {
            let bytes = match chunk {
                Ok(bytes) => bytes,
                Err(error) => {
                    let _ = tx.send(AssistantMessageEvent::Error(error.to_string()));
                    return;
                }
            };

            for data in decoder.push(&bytes) {
                let Ok(value) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                match value["type"].as_str().unwrap_or("") {
                    "content_block_start" if value["content_block"]["type"] == "tool_use" => {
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
                    "content_block_delta" => {
                        if let Some(text) = value["delta"]["text"].as_str() {
                            let _ = tx.send(AssistantMessageEvent::TextDelta(text.to_string()));
                        }
                        if let Some(thinking) = value["delta"]["thinking"].as_str() {
                            let _ =
                                tx.send(AssistantMessageEvent::ThinkingDelta(thinking.to_string()));
                        }
                        if let Some(arguments) = value["delta"]["partial_json"].as_str() {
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
                        return;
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
        let _ = tx.send(AssistantMessageEvent::Done { usage: None });
    });

    Box::pin(UnboundedReceiverStream::new(rx))
}

pub(crate) fn gemini(response: Response) -> EventStream {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let mut byte_stream = response.bytes_stream();

    tokio::spawn(async move {
        let mut decoder = SseDecoder::default();
        while let Some(chunk) = byte_stream.next().await {
            let bytes = match chunk {
                Ok(bytes) => bytes,
                Err(error) => {
                    let _ = tx.send(AssistantMessageEvent::Error(error.to_string()));
                    return;
                }
            };

            for data in decoder.push(&bytes) {
                let Ok(value) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                if let Some(parts) = value["candidates"][0]["content"]["parts"].as_array() {
                    for part in parts {
                        if let Some(text) = part["text"].as_str() {
                            let _ = tx.send(AssistantMessageEvent::TextDelta(text.to_string()));
                        }
                        if let Some(call) = part["functionCall"].as_object() {
                            let name = call
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let arguments = call
                                .get("args")
                                .cloned()
                                .unwrap_or_else(|| serde_json::json!({}));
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
                    return;
                }
            }
        }
        let _ = tx.send(AssistantMessageEvent::Done { usage: None });
    });

    Box::pin(UnboundedReceiverStream::new(rx))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decoder_handles_sse_lines_split_across_chunks() {
        let mut decoder = SseDecoder::default();
        assert!(decoder.push(b"data: {\"part\":").is_empty());
        assert_eq!(
            decoder.push(b"1}\n\ndata: [DONE]\n"),
            vec!["{\"part\":1}", "[DONE]"]
        );
    }
}
