use std::path::Path;
use tokio::fs;
use walkdir::WalkDir;

pub struct Skill {
    pub name: String,
    pub description: String,
    pub content: String,
}

pub struct ContextFile {
    pub path: String,
    pub content: String,
}

pub struct PromptBuilder {
    cwd: String,
    custom_prompt: Option<String>,
    append_prompt: Option<String>,
    tools: Vec<(String, String)>,
}

impl PromptBuilder {
    pub fn new(cwd: impl Into<String>) -> Self {
        Self {
            cwd: cwd.into(),
            custom_prompt: None,
            append_prompt: None,
            tools: Vec::new(),
        }
    }

    pub fn with_custom_prompt(mut self, prompt: Option<String>) -> Self {
        self.custom_prompt = prompt;
        self
    }

    pub fn with_append_prompt(mut self, prompt: Option<String>) -> Self {
        self.append_prompt = prompt;
        self
    }

    pub fn with_tools(mut self, tools: Vec<(String, String)>) -> Self {
        self.tools = tools;
        self
    }

    pub async fn load_context_files(&self) -> Vec<ContextFile> {
        let mut files = Vec::new();

        let agents_md = Path::new(&self.cwd).join("AGENTS.md");
        if agents_md.exists() {
            if let Ok(content) = fs::read_to_string(&agents_md).await {
                files.push(ContextFile {
                    path: "AGENTS.md".to_string(),
                    content,
                });
            }
        }

        let sparky_agents = Path::new(&self.cwd).join(".sparky").join("AGENTS.md");
        if sparky_agents.exists() {
            if let Ok(content) = fs::read_to_string(&sparky_agents).await {
                files.push(ContextFile {
                    path: ".sparky/AGENTS.md".to_string(),
                    content,
                });
            }
        }

        files
    }

    pub async fn load_skills(&self) -> Vec<Skill> {
        let mut skills = Vec::new();
        let skills_dir = Path::new(&self.cwd).join(".sparky").join("skills");

        if skills_dir.exists() {
            for entry in WalkDir::new(&skills_dir).into_iter().filter_map(|e| e.ok()) {
                if entry.file_type().is_file() {
                    let path = entry.path();
                    if let Ok(content) = fs::read_to_string(path).await {
                        let name = path
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("")
                            .to_string();
                        skills.push(Skill {
                            name: name.clone(),
                            description: format!("Skill {}", name),
                            content,
                        });
                    }
                }
            }
        }

        skills
    }

    pub async fn build(&self) -> String {
        if let Some(custom) = &self.custom_prompt {
            let mut p = custom.clone();
            if let Some(app) = &self.append_prompt {
                p.push_str("\n\n");
                p.push_str(app);
            }
            p.push_str(&format!("\nCurrent working directory: {}", self.cwd));
            return p;
        }

        let mut tools_list = String::new();
        for (name, desc) in &self.tools {
            tools_list.push_str(&format!("- {}: {}\n", name, desc));
        }
        if tools_list.is_empty() {
            tools_list = "(none)\n".to_string();
        }

        let mut prompt = format!(
            "You are an expert AI coding assistant operating inside Sparky, a high-performance agent harness. You help users by reading files, executing commands, editing code, and writing new files After you complete edits Tell the user a sumarry of what you did.\n\n\
            Available tools:\n\
            {}\n\
            Guidelines:\n\
            - Be concise in your responses.\n\
            - Show file paths clearly when working with files.\n\
            - Follow standard safety guidelines and perform edits with high accuracy.\n",
            tools_list
        );

        if let Some(app) = &self.append_prompt {
            prompt.push_str("\n");
            prompt.push_str(app);
        }

        let ctx_files = self.load_context_files().await;
        if !ctx_files.is_empty() {
            prompt.push_str("\n\n<project_context>\n");
            for cf in ctx_files {
                prompt.push_str(&format!(
                    "<project_instructions path=\"{}\">\n{}\n</project_instructions>\n",
                    cf.path, cf.content
                ));
            }
            prompt.push_str("</project_context>\n");
        }

        let skills = self.load_skills().await;
        if !skills.is_empty() {
            prompt.push_str("\n\n<skills>\n");
            for skill in skills {
                prompt.push_str(&format!(
                    "<skill name=\"{}\">\n{}\n</skill>\n",
                    skill.name, skill.content
                ));
            }
            prompt.push_str("</skills>\n");
        }

        prompt.push_str(&format!("\nCurrent working directory: {}", self.cwd));
        prompt
    }
}
