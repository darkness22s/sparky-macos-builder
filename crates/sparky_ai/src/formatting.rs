use crate::types::{Message, Role, ToolParamSchema};
use serde_json::{json, Value};

pub(crate) fn openai_messages(messages: &[Message]) -> Vec<Value> {
    messages
        .iter()
        .filter_map(|message| match &message.role {
            Role::System => Some(json!({ "role": "system", "content": message.text() })),
            Role::User | Role::Custom(_) => {
                Some(json!({ "role": "user", "content": message.text() }))
            }
            Role::Assistant => {
                let mut value = json!({ "role": "assistant", "content": message.text() });
                if let Some(tool_calls) = &message.tool_calls {
                    value["tool_calls"] = json!(tool_calls
                        .iter()
                        .map(|call| json!({
                            "id": call.id,
                            "type": "function",
                            "function": {
                                "name": call.name,
                                "arguments": call.arguments.to_string(),
                            }
                        }))
                        .collect::<Vec<_>>());
                }
                Some(value)
            }
            Role::Tool => message.tool_result.as_ref().map(|result| {
                json!({
                    "role": "tool",
                    "tool_call_id": result.tool_call_id,
                    "content": result.output,
                })
            }),
        })
        .collect()
}

pub(crate) fn openai_tools(tools: &[ToolParamSchema]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                }
            })
        })
        .collect()
}

pub(crate) fn anthropic_messages(messages: &[Message]) -> (String, Vec<Value>) {
    let mut system = String::new();
    let mut formatted = Vec::new();

    for message in messages {
        match &message.role {
            Role::System => {
                system.push_str(&message.text());
                system.push('\n');
            }
            Role::User | Role::Custom(_) => {
                formatted.push(json!({ "role": "user", "content": message.text() }));
            }
            Role::Assistant => {
                let mut content = Vec::new();
                if !message.text().is_empty() {
                    content.push(json!({ "type": "text", "text": message.text() }));
                }
                for call in message.tool_calls.clone().unwrap_or_default() {
                    content.push(json!({
                        "type": "tool_use",
                        "id": call.id,
                        "name": call.name,
                        "input": call.arguments,
                    }));
                }
                formatted.push(json!({ "role": "assistant", "content": content }));
            }
            Role::Tool => {
                if let Some(result) = &message.tool_result {
                    formatted.push(json!({
                        "role": "user",
                        "content": [{
                            "type": "tool_result",
                            "tool_use_id": result.tool_call_id,
                            "content": result.output,
                            "is_error": result.is_error,
                        }]
                    }));
                }
            }
        }
    }

    (system.trim().to_string(), formatted)
}

pub(crate) fn anthropic_tools(tools: &[ToolParamSchema]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            json!({
                "name": tool.name,
                "description": tool.description,
                "input_schema": tool.parameters,
            })
        })
        .collect()
}

pub(crate) fn gemini_messages(messages: &[Message]) -> (Option<Value>, Vec<Value>) {
    let mut system = None;
    let mut contents = Vec::new();

    for message in messages {
        match &message.role {
            Role::System => {
                system = Some(json!({ "parts": [{ "text": message.text() }] }));
            }
            Role::User | Role::Custom(_) => contents.push(json!({
                "role": "user",
                "parts": [{ "text": message.text() }],
            })),
            Role::Assistant => {
                let mut parts = Vec::new();
                if !message.text().is_empty() {
                    parts.push(json!({ "text": message.text() }));
                }
                for call in message.tool_calls.clone().unwrap_or_default() {
                    parts.push(json!({
                        "functionCall": { "name": call.name, "args": call.arguments }
                    }));
                }
                contents.push(json!({ "role": "model", "parts": parts }));
            }
            Role::Tool => {
                if let Some(result) = &message.tool_result {
                    contents.push(json!({
                        "role": "user",
                        "parts": [{
                            "functionResponse": {
                                "name": result.tool_call_id,
                                "response": {
                                    "output": result.output,
                                    "is_error": result.is_error,
                                }
                            }
                        }]
                    }));
                }
            }
        }
    }

    (system, contents)
}

pub(crate) fn gemini_tools(tools: &[ToolParamSchema]) -> Value {
    json!([{
        "functionDeclarations": tools
            .iter()
            .map(|tool| json!({
                "name": tool.name,
                "description": tool.description,
                "parameters": tool.parameters,
            }))
            .collect::<Vec<_>>()
    }])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openai_preserves_assistant_tool_calls_and_results() {
        let messages = vec![
            Message::assistant(
                "",
                Some(vec![crate::types::ToolCall {
                    id: "call-1".to_string(),
                    name: "read".to_string(),
                    arguments: json!({ "path": "README.md" }),
                }]),
            ),
            Message::tool_result("call-1", "contents", false),
        ];

        let formatted = openai_messages(&messages);
        assert_eq!(formatted[0]["tool_calls"][0]["function"]["name"], "read");
        assert_eq!(formatted[1]["tool_call_id"], "call-1");
    }
}
