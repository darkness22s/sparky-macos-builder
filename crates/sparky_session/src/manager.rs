use crate::types::{SessionEntry, SessionHeader, CURRENT_SESSION_VERSION};
use sparky_ai::Message;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

pub struct SessionManager {
    session_file: PathBuf,
    header: SessionHeader,
    entries: Vec<SessionEntry>,
    by_id: HashMap<String, SessionEntry>,
    leaf_id: Option<String>,
}

impl SessionManager {
    pub async fn create_new(cwd: &str, parent_session: Option<String>) -> anyhow::Result<Self> {
        let session_dir = Path::new(cwd).join(".sparky").join("sessions");
        fs::create_dir_all(&session_dir).await?;

        let id = Uuid::new_v4().to_string();
        let filename = format!("{}.jsonl", id);
        let session_file = session_dir.join(filename);

        let header = SessionHeader {
            r#type: "session".to_string(),
            version: CURRENT_SESSION_VERSION,
            id: id.clone(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            cwd: cwd.to_string(),
            parent_session,
        };

        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&session_file)
            .await?;

        let header_str = serde_json::to_string(&header)?;
        file.write_all(format!("{}\n", header_str).as_bytes())
            .await?;

        Ok(Self {
            session_file,
            header,
            entries: Vec::new(),
            by_id: HashMap::new(),
            leaf_id: None,
        })
    }

    pub async fn load(cwd: &str, session_id: &str) -> anyhow::Result<Self> {
        let normalized_id = Uuid::parse_str(session_id)
            .map_err(|_| anyhow::anyhow!("Invalid Sparky session id"))?
            .to_string();
        let session_file = Path::new(cwd)
            .join(".sparky")
            .join("sessions")
            .join(format!("{}.jsonl", normalized_id));
        let content = fs::read_to_string(&session_file).await.map_err(|error| {
            anyhow::anyhow!(
                "Unable to resume Sparky session '{}' from '{}': {}",
                normalized_id,
                session_file.display(),
                error
            )
        })?;
        let mut lines = content.lines();
        let header_line = lines
            .next()
            .ok_or_else(|| anyhow::anyhow!("Sparky session file is empty"))?;
        let header: SessionHeader = serde_json::from_str(header_line)?;
        anyhow::ensure!(header.r#type == "session", "Invalid Sparky session header");
        anyhow::ensure!(
            header.version <= CURRENT_SESSION_VERSION,
            "Sparky session version {} is newer than supported version {}",
            header.version,
            CURRENT_SESSION_VERSION
        );
        anyhow::ensure!(
            header.id == normalized_id,
            "Sparky session header id does not match its filename"
        );

        let mut entries = Vec::new();
        let mut by_id = HashMap::new();
        let mut leaf_id = None;
        for (index, line) in lines.enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let entry: SessionEntry = serde_json::from_str(line).map_err(|error| {
                anyhow::anyhow!(
                    "Invalid entry on line {} of Sparky session '{}': {}",
                    index + 2,
                    normalized_id,
                    error
                )
            })?;
            leaf_id = Some(entry.id().to_string());
            by_id.insert(entry.id().to_string(), entry.clone());
            entries.push(entry);
        }

        Ok(Self {
            session_file,
            header,
            entries,
            by_id,
            leaf_id,
        })
    }

    pub async fn append_entry(&mut self, entry: SessionEntry) -> anyhow::Result<()> {
        let line = serde_json::to_string(&entry)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.session_file)
            .await?;

        file.write_all(format!("{}\n", line).as_bytes()).await?;
        self.leaf_id = Some(entry.id().to_string());
        self.by_id.insert(entry.id().to_string(), entry.clone());
        self.entries.push(entry);
        Ok(())
    }

    pub async fn append_message(&mut self, message: Message) -> anyhow::Result<String> {
        let entry_id = Uuid::new_v4().to_string()[..8].to_string();
        let entry = SessionEntry::Message {
            id: entry_id.clone(),
            parent_id: self.leaf_id.clone(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            message,
        };
        self.append_entry(entry).await?;
        Ok(entry_id)
    }

    pub fn build_context_messages(&self) -> Vec<Message> {
        let mut messages = Vec::new();

        // Trace leaf back to root
        let mut path_entries = Vec::new();
        let mut curr_id = self.leaf_id.as_deref();

        while let Some(id) = curr_id {
            if let Some(entry) = self.by_id.get(id) {
                path_entries.push(entry);
                curr_id = entry.parent_id();
            } else {
                break;
            }
        }

        path_entries.reverse();

        for entry in path_entries {
            match entry {
                SessionEntry::Message { message, .. } => {
                    messages.push(message.clone());
                }
                SessionEntry::CustomMessage { content, .. } => {
                    messages.push(Message::user(content.clone()));
                }
                SessionEntry::Compaction { summary, .. } => {
                    messages.push(Message::system(format!(
                        "[Compaction Summary]: {}",
                        summary
                    )));
                }
                SessionEntry::BranchSummary { summary, .. } => {
                    messages.push(Message::system(format!("[Branch Summary]: {}", summary)));
                }
                _ => {}
            }
        }

        messages
    }

    pub fn session_file(&self) -> &Path {
        &self.session_file
    }

    pub fn session_id(&self) -> &str {
        &self.header.id
    }
}
