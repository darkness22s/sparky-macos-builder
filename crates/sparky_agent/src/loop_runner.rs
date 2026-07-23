use futures::StreamExt;
use sparky_ai::{AssistantMessageEvent, CompletionOptions, LlmProvider, Message, ToolCall};
use sparky_compaction::CompactionEngine;
use sparky_config::{max_output_tokens_for_model, DEFAULT_MAX_TURNS};
use sparky_extensions::{EventBus, SparkyEvent};
use sparky_prompt::PromptBuilder;
use sparky_session::SessionManager;
use sparky_tools::ToolRegistry;
use std::collections::HashMap;
use std::sync::Arc;

pub struct AgentLoopOptions {
    pub cwd: String,
    pub model_name: String,
    pub max_turns: usize,
    pub temperature: Option<f32>,
    pub append_system_prompt: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use futures::stream;
    use sparky_ai::EventStream;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct StreamingProvider;

    struct ToolLimitProvider {
        calls: std::sync::atomic::AtomicUsize,
    }

    struct MalformedToolArgumentsProvider {
        calls: std::sync::atomic::AtomicUsize,
    }

    #[async_trait]
    impl LlmProvider for StreamingProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta("Hel".to_string()),
                AssistantMessageEvent::TextDelta("lo".to_string()),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    #[async_trait]
    impl LlmProvider for ToolLimitProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            _messages: &[Message],
            options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            let call = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if call == 0 {
                assert!(!options.tools.is_empty());
                return Ok(Box::pin(stream::iter(vec![
                    AssistantMessageEvent::TextDelta("Let me inspect the file.".to_string()),
                    AssistantMessageEvent::ToolCallDelta {
                        id: "call-1".to_string(),
                        name: "read".to_string(),
                        arguments_delta: r#"{"path":"README.md"}"#.to_string(),
                    },
                    AssistantMessageEvent::Done { usage: None },
                ])));
            }

            assert!(options.tools.is_empty());
            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta(
                    "I inspected the file and saved the completed work.".to_string(),
                ),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    #[async_trait]
    impl LlmProvider for MalformedToolArgumentsProvider {
        fn provider_name(&self) -> &str {
            "test"
        }

        async fn complete(
            &self,
            _messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<Message> {
            anyhow::bail!("the streaming agent loop must not call complete")
        }

        async fn stream(
            &self,
            messages: &[Message],
            _options: &CompletionOptions,
        ) -> anyhow::Result<EventStream> {
            let call = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if call == 0 {
                return Ok(Box::pin(stream::iter(vec![
                    AssistantMessageEvent::ToolCallDelta {
                        id: "bad-call".to_string(),
                        name: "read".to_string(),
                        arguments_delta: r#"{"path":"README.md""#.to_string(),
                    },
                    AssistantMessageEvent::Done { usage: None },
                ])));
            }

            let parse_error = messages
                .iter()
                .filter_map(|message| message.tool_result.as_ref())
                .find(|result| result.tool_call_id == "bad-call")
                .expect("malformed arguments should be returned to the model");
            assert!(parse_error.is_error);
            assert!(parse_error
                .output
                .contains("Failed to parse arguments JSON"));

            Ok(Box::pin(stream::iter(vec![
                AssistantMessageEvent::TextDelta("Recovered from malformed arguments.".to_string()),
                AssistantMessageEvent::Done { usage: None },
            ])))
        }
    }

    fn temporary_workspace() -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock should be after unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "sparky-streaming-test-{}-{suffix}",
            std::process::id()
        ))
    }

    #[tokio::test]
    async fn forwards_deltas_while_reconstructing_the_final_message() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let agent = AgentLoop::new(
            Arc::new(StreamingProvider),
            ToolRegistry::new(),
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 1,
                ..AgentLoopOptions::default()
            },
        );
        let mut deltas = Vec::new();

        let response = agent
            .run_turn_streaming("Say hello", &mut session, |event| {
                if let AssistantMessageEvent::TextDelta(delta) = event {
                    deltas.push(delta.clone());
                }
            })
            .await
            .unwrap();

        assert_eq!(deltas, vec!["Hel", "lo"]);
        assert_eq!(response, "Hello");
        tokio::fs::remove_dir_all(workspace).await.unwrap();
    }

    #[tokio::test]
    async fn forces_a_closing_response_after_the_tool_turn_limit() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        tokio::fs::write(workspace.join("README.md"), "test content\n")
            .await
            .unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let provider = Arc::new(ToolLimitProvider {
            calls: std::sync::atomic::AtomicUsize::new(0),
        });
        let agent = AgentLoop::new(
            provider.clone(),
            ToolRegistry::new(),
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 1,
                ..AgentLoopOptions::default()
            },
        );
        let mut deltas = Vec::new();

        let response = agent
            .run_turn_streaming("Inspect the file", &mut session, |event| {
                if let AssistantMessageEvent::TextDelta(delta) = event {
                    deltas.push(delta.clone());
                }
            })
            .await
            .unwrap();

        assert_eq!(provider.calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert_eq!(
            deltas,
            vec![
                "Let me inspect the file.",
                "I inspected the file and saved the completed work."
            ]
        );
        assert_eq!(
            response,
            "Let me inspect the file.I inspected the file and saved the completed work."
        );
        tokio::fs::remove_dir_all(workspace).await.unwrap();
    }

    #[tokio::test]
    async fn returns_malformed_tool_arguments_to_the_model_as_an_error_result() {
        let workspace = temporary_workspace();
        tokio::fs::create_dir_all(&workspace).await.unwrap();
        let cwd = workspace.to_string_lossy().to_string();
        let mut session = SessionManager::create_new(&cwd, None).await.unwrap();
        let provider = Arc::new(MalformedToolArgumentsProvider {
            calls: std::sync::atomic::AtomicUsize::new(0),
        });
        let agent = AgentLoop::new(
            provider.clone(),
            ToolRegistry::new(),
            EventBus::new(),
            AgentLoopOptions {
                cwd,
                max_turns: 2,
                ..AgentLoopOptions::default()
            },
        );

        let response = agent
            .run_turn("Trigger a malformed tool call", &mut session)
            .await
            .unwrap();

        assert_eq!(response, "Recovered from malformed arguments.");
        assert_eq!(provider.calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        drop(agent);
        drop(provider);
        drop(session);
        tokio::fs::remove_dir_all(workspace).await.unwrap();
    }
}

impl Default for AgentLoopOptions {
    fn default() -> Self {
        Self {
            cwd: ".".to_string(),
            model_name: "gpt-4o".to_string(),
            max_turns: DEFAULT_MAX_TURNS,
            temperature: Some(0.7),
            append_system_prompt: None,
        }
    }
}

pub struct AgentLoop {
    provider: Arc<dyn LlmProvider>,
    tool_registry: ToolRegistry,
    event_bus: EventBus,
    compaction: CompactionEngine,
    options: AgentLoopOptions,
}

impl AgentLoop {
    pub fn new(
        provider: Arc<dyn LlmProvider>,
        tool_registry: ToolRegistry,
        event_bus: EventBus,
        options: AgentLoopOptions,
    ) -> Self {
        Self {
            provider,
            tool_registry,
            event_bus,
            compaction: CompactionEngine::default(),
            options,
        }
    }

    pub async fn run_turn(
        &self,
        user_prompt: &str,
        session: &mut SessionManager,
    ) -> anyhow::Result<String> {
        self.run_turn_streaming(user_prompt, session, |_| {}).await
    }

    pub async fn run_turn_streaming<F>(
        &self,
        user_prompt: &str,
        session: &mut SessionManager,
        mut on_event: F,
    ) -> anyhow::Result<String>
    where
        F: FnMut(&AssistantMessageEvent),
    {
        let tools_schemas = self.tool_registry.get_schemas();
        let tool_descriptions: Vec<(String, String)> = tools_schemas
            .iter()
            .map(|t| (t.name.clone(), t.description.clone()))
            .collect();

        let prompt_builder = PromptBuilder::new(&self.options.cwd)
            .with_tools(tool_descriptions)
            .with_append_prompt(self.options.append_system_prompt.clone());
        let system_prompt = prompt_builder.build().await;

        self.event_bus.emit(&SparkyEvent::BeforeAgentStart {
            prompt: user_prompt.to_string(),
            system_prompt: system_prompt.clone(),
        });

        // Add user message to session if non-empty
        if !user_prompt.trim().is_empty() {
            session.append_message(Message::user(user_prompt)).await?;
        }

        self.event_bus.emit(&SparkyEvent::AgentStart);

        let mut turn_count = 0;
        let mut completed_naturally = false;
        let mut final_response = String::new();

        while turn_count < self.options.max_turns {
            turn_count += 1;

            self.event_bus.emit(&SparkyEvent::TurnStart {
                turn_index: turn_count,
            });

            let mut context_messages = vec![Message::system(&system_prompt)];
            context_messages.extend(session.build_context_messages());

            let completion_options = CompletionOptions {
                model: self.options.model_name.clone(),
                temperature: self.options.temperature,
                max_tokens: Some(max_output_tokens_for_model(&self.options.model_name)),
                tools: tools_schemas.clone(),
                ..Default::default()
            };

            let mut event_stream = match self
                .provider
                .stream(&context_messages, &completion_options)
                .await
            {
                Ok(stream) => stream,
                Err(e) => {
                    tracing::error!("LLM stream failed: {}", e);
                    return Err(e);
                }
            };

            let mut text_output = String::new();
            let mut tool_call_parts: Vec<(String, String, String)> = Vec::new();
            while let Some(event) = event_stream.next().await {
                on_event(&event);
                match event {
                    AssistantMessageEvent::TextDelta(delta) => {
                        text_output.push_str(&delta);
                    }
                    AssistantMessageEvent::ToolCallDelta {
                        id,
                        name,
                        arguments_delta,
                    } => {
                        if let Some((_, stored_name, stored_arguments)) = tool_call_parts
                            .iter_mut()
                            .find(|(stored_id, _, _)| *stored_id == id)
                        {
                            if !name.is_empty() {
                                *stored_name = name;
                            }
                            stored_arguments.push_str(&arguments_delta);
                        } else {
                            tool_call_parts.push((id, name, arguments_delta));
                        }
                    }
                    AssistantMessageEvent::Error(message) => anyhow::bail!(message),
                    AssistantMessageEvent::ThinkingDelta(_)
                    | AssistantMessageEvent::Done { .. } => {}
                }
            }

            let mut malformed_arguments = HashMap::new();
            let tool_calls: Vec<ToolCall> = tool_call_parts
                .into_iter()
                .map(|(id, name, arguments)| {
                    let parsed_arguments = match serde_json::from_str(&arguments) {
                        Ok(arguments) => arguments,
                        Err(err) => {
                            let message = format!("Failed to parse arguments JSON: {err}");
                            tracing::error!(
                                tool_call_id = %id,
                                tool_name = %name,
                                error = %err,
                                "LLM returned malformed tool arguments"
                            );
                            malformed_arguments.insert(id.clone(), message);
                            serde_json::json!({})
                        }
                    };

                    ToolCall {
                        id,
                        name,
                        arguments: parsed_arguments,
                    }
                })
                .collect();
            let mut assistant_msg = Message::assistant(
                text_output.clone(),
                if tool_calls.is_empty() {
                    None
                } else {
                    Some(tool_calls)
                },
            );
            assistant_msg.provider = Some(self.provider.provider_name().to_string());
            assistant_msg.model = Some(self.options.model_name.clone());

            if !text_output.is_empty() {
                final_response.push_str(&text_output);
            }

            session.append_message(assistant_msg.clone()).await?;

            let tool_calls = assistant_msg.tool_calls.clone().unwrap_or_default();

            if tool_calls.is_empty() {
                self.event_bus.emit(&SparkyEvent::TurnEnd {
                    turn_index: turn_count,
                });
                completed_naturally = true;
                break;
            }

            // Execute tools
            for tool_call in tool_calls {
                if let Some(error) = malformed_arguments.remove(&tool_call.id) {
                    self.record_tool_call_error(&tool_call, error, session)
                        .await?;
                } else {
                    self.execute_tool_call(&tool_call, session).await?;
                }
            }

            self.event_bus.emit(&SparkyEvent::TurnEnd {
                turn_index: turn_count,
            });

            // Check compaction
            let context_window =
                CompactionEngine::context_window_for_model(&self.options.model_name);
            let _ = self
                .compaction
                .compact(
                    session,
                    self.provider.clone(),
                    &self.options.model_name,
                    context_window,
                )
                .await;
        }

        if !completed_naturally {
            tracing::warn!(
                "Agent loop reached maximum turns limit ({}); requesting a final response without tools",
                self.options.max_turns
            );
            turn_count += 1;
            self.event_bus.emit(&SparkyEvent::TurnStart {
                turn_index: turn_count,
            });

            let mut context_messages = vec![Message::system(&system_prompt)];
            context_messages.extend(session.build_context_messages());
            context_messages.push(Message::user(
                "You have reached the tool-call limit. Do not call any more tools. Give the user a concise final response now. Summarize what you completed, what remains, and the current verification status. Never end with an unfinished sentence or a promise to perform another action.",
            ));
            let completion_options = CompletionOptions {
                model: self.options.model_name.clone(),
                temperature: self.options.temperature,
                max_tokens: Some(max_output_tokens_for_model(&self.options.model_name)),
                tools: Vec::new(),
                ..Default::default()
            };
            let mut event_stream = self
                .provider
                .stream(&context_messages, &completion_options)
                .await?;
            let mut closing_response = String::new();
            while let Some(event) = event_stream.next().await {
                on_event(&event);
                match event {
                    AssistantMessageEvent::TextDelta(delta) => closing_response.push_str(&delta),
                    AssistantMessageEvent::Error(message) => anyhow::bail!(message),
                    AssistantMessageEvent::ThinkingDelta(_)
                    | AssistantMessageEvent::ToolCallDelta { .. }
                    | AssistantMessageEvent::Done { .. } => {}
                }
            }
            if closing_response.trim().is_empty() {
                closing_response = "I reached the tool-call limit before I could finish. The completed changes are saved, but additional work or verification may still be needed.".to_string();
                on_event(&AssistantMessageEvent::TextDelta(closing_response.clone()));
            }
            final_response.push_str(&closing_response);
            session
                .append_message(Message::assistant(closing_response, None))
                .await?;
            self.event_bus.emit(&SparkyEvent::TurnEnd {
                turn_index: turn_count,
            });
        }

        self.event_bus.emit(&SparkyEvent::AgentEnd);
        Ok(final_response)
    }

    async fn execute_tool_call(
        &self,
        tool_call: &ToolCall,
        session: &mut SessionManager,
    ) -> anyhow::Result<()> {
        self.event_bus.emit(&SparkyEvent::ToolExecutionStart {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            arguments: tool_call.arguments.clone(),
        });

        let result = if let Some(tool) = self.tool_registry.get(&tool_call.name) {
            match tool
                .execute(tool_call.arguments.clone(), &self.options.cwd)
                .await
            {
                Ok(res) => res,
                Err(e) => {
                    sparky_tools::ToolExecutionResult::error(format!("Tool execution error: {}", e))
                }
            }
        } else {
            sparky_tools::ToolExecutionResult::error(format!("Unknown tool: {}", tool_call.name))
        };

        self.event_bus.emit(&SparkyEvent::ToolExecutionEnd {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            output: result.output.clone(),
            is_error: result.is_error,
        });

        let tool_result_msg =
            Message::tool_result(tool_call.id.clone(), result.output, result.is_error);
        session.append_message(tool_result_msg).await?;

        Ok(())
    }

    async fn record_tool_call_error(
        &self,
        tool_call: &ToolCall,
        error: String,
        session: &mut SessionManager,
    ) -> anyhow::Result<()> {
        self.event_bus.emit(&SparkyEvent::ToolExecutionStart {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            arguments: tool_call.arguments.clone(),
        });
        self.event_bus.emit(&SparkyEvent::ToolExecutionEnd {
            tool_call_id: tool_call.id.clone(),
            tool_name: tool_call.name.clone(),
            output: error.clone(),
            is_error: true,
        });
        session
            .append_message(Message::tool_result(tool_call.id.clone(), error, true))
            .await?;
        Ok(())
    }
}
