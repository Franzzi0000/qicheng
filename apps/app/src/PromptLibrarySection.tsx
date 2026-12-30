import { useState } from "react";
import { useAndroidBack } from "./backNav";
import {
  createCustomPrompt,
  DEFAULT_SYSTEM_PROMPT,
  isDefaultPrompt,
  loadPromptLibrary,
  PROMPT_DESC_MAX,
  PROMPT_INSTRUCTION_MAX,
  PROMPT_NAME_MAX,
  PROMPT_SYSTEM_MAX,
  resetBuiltinPrompt,
  savePromptLibrary,
  type PromptItem,
} from "./promptLibrary";

type EditorDraft = {
  mode: "new" | "edit";
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  instruction: string;
  builtin: boolean;
};

function draftFromItem(item: PromptItem): EditorDraft {
  return {
    mode: "edit",
    id: item.id,
    name: item.name,
    description: item.description,
    systemPrompt: item.systemPrompt,
    instruction: item.instruction,
    builtin: item.builtin,
  };
}

function PromptEditorDialog({
  draft,
  onCancel,
  onSave,
}: {
  draft: EditorDraft;
  onCancel: () => void;
  onSave: (draft: EditorDraft) => void;
}) {
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);
  const [systemPrompt, setSystemPrompt] = useState(draft.systemPrompt);
  const [instruction, setInstruction] = useState(draft.instruction);
  const [error, setError] = useState("");

  useAndroidBack(() => {
    onCancel();
    return true;
  });

  function submit() {
    const n = name.trim();
    const ins = instruction.trim();
    if (!n) {
      setError("请填写动作名称。");
      return;
    }
    if (!ins) {
      setError("请填写提示词内容。");
      return;
    }
    onSave({
      ...draft,
      name: n.slice(0, PROMPT_NAME_MAX),
      description: description.trim().slice(0, PROMPT_DESC_MAX),
      systemPrompt: systemPrompt.trim().slice(0, PROMPT_SYSTEM_MAX) || DEFAULT_SYSTEM_PROMPT,
      instruction: ins.slice(0, PROMPT_INSTRUCTION_MAX),
    });
  }

  return (
    <div className="dialog-overlay prompt-dialog-overlay" onClick={onCancel}>
      <div
        className="dialog prompt-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={draft.mode === "new" ? "新建提示词" : "编辑提示词"}
      >
        <h3>{draft.mode === "new" ? "新建提示词" : `编辑「${draft.name}」`}</h3>
        <label>
          <span>动作名称（最多 {PROMPT_NAME_MAX} 字，显示在选区工具栏）</span>
          <input
            autoFocus={draft.mode === "new"}
            value={name}
            maxLength={PROMPT_NAME_MAX}
            disabled={draft.builtin}
            placeholder="例如：改紧张、扩写、古风润色"
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
        </label>
        <label>
          <span>一句话说明（可选）</span>
          <input
            value={description}
            maxLength={PROMPT_DESC_MAX}
            placeholder="给这个动作写个简短说明"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label>
          <span>提示词 / 修改要求</span>
          <textarea
            autoFocus={draft.mode === "edit"}
            rows={5}
            value={instruction}
            maxLength={PROMPT_INSTRUCTION_MAX}
            placeholder="告诉模型要怎么处理选中的文字…"
            onChange={(e) => {
              setInstruction(e.target.value);
              setError("");
            }}
          />
        </label>
        <p className="prompt-hint">
          不写占位符时，会自动附带作品名、章节名、上下文字段与选中正文。需要精细控制时可用占位符：{"{{text}}"} 选中正文、{"{{before}}"} 上文、{"{{after}}"} 下文、{"{{work}}"} 作品名、{"{{chapter}}"} 章节名。
        </p>
        <label>
          <span>系统提示词（可选，留空使用默认编辑人设）</span>
          <textarea
            rows={3}
            value={systemPrompt}
            maxLength={PROMPT_SYSTEM_MAX}
            onChange={(e) => setSystemPrompt(e.target.value)}
          />
        </label>
        {error ? <div className="prompt-error" role="alert">{error}</div> : null}
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary setting-action-btn" onClick={submit}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

export default function PromptLibrarySection() {
  const [prompts, setPrompts] = useState<PromptItem[]>(() => loadPromptLibrary());
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [deleting, setDeleting] = useState<PromptItem | null>(null);
  const [notice, setNotice] = useState("");

  useAndroidBack(() => {
    if (!deleting) return false;
    setDeleting(null);
    return true;
  });

  function persist(next: PromptItem[]) {
    setPrompts(savePromptLibrary(next));
  }

  function startNew() {
    if (prompts.length >= 20) {
      setNotice("最多保存 20 个提示词，请先删除不用的自定义提示词。");
      return;
    }
    setNotice("");
    setDraft({
      mode: "new",
      id: "",
      name: "",
      description: "",
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      instruction: "",
      builtin: false,
    });
  }

  function saveDraft(d: EditorDraft) {
    if (d.mode === "new") {
      const item = createCustomPrompt({
        name: d.name,
        description: d.description,
        systemPrompt: d.systemPrompt,
        instruction: d.instruction,
      });
      persist([...prompts, item]);
      setNotice(`已新建「${item.name}」`);
    } else {
      persist(prompts.map((p) => (p.id === d.id ? {
        ...p,
        name: d.builtin ? p.name : d.name,
        description: d.builtin ? p.description : d.description,
        systemPrompt: d.systemPrompt,
        instruction: d.instruction,
      } : p)));
      setNotice(`已保存「${d.name}」`);
    }
    setDraft(null);
  }

  function resetBuiltin(item: PromptItem) {
    const def = resetBuiltinPrompt(item.id);
    if (!def) return;
    persist(prompts.map((p) => (p.id === item.id ? def : p)));
    setNotice(`已恢复「${def.name}」的默认提示词`);
  }

  function confirmDelete() {
    if (!deleting) return;
    persist(prompts.filter((p) => p.id !== deleting.id));
    setNotice(`已删除「${deleting.name}」`);
    setDeleting(null);
  }

  return (
    <section>
      <h2 className="settings-section-title">提示词库与 AI 辅助</h2>
      <div className="settings-card">
        <div className="setting-row column">
          <div>
            <div className="setting-name">动作与提示词</div>
            <div className="setting-desc">
              在正文中选中文字后，选区工具栏会列出这里的动作。内置润色、纠错、续写、去AI味，也可以新建自己的动作；点击动作名称可修改提示词。
            </div>
          </div>
          <button type="button" className="primary setting-action-btn prompt-new-btn" onClick={startNew}>
            ＋ 新建提示词
          </button>
          {notice ? <p className="prompt-notice" role="status">{notice}</p> : null}
          <div className="prompt-list">
            {prompts.map((item) => {
              const modified = item.builtin && !isDefaultPrompt(item);
              return (
                <div className="prompt-item" key={item.id}>
                  <div className="prompt-item-head">
                    <div className="prompt-item-title">
                      <span className="prompt-item-name">{item.name}</span>
                      <span className={`prompt-item-tag${item.builtin ? "" : " custom"}`}>
                        {item.builtin ? (modified ? "内置 · 已改" : "内置") : "自定义"}
                      </span>
                    </div>
                    <div className="prompt-item-actions">
                      <button type="button" className="prompt-link-btn" onClick={() => setDraft(draftFromItem(item))}>
                        编辑
                      </button>
                      {modified ? (
                        <button type="button" className="prompt-link-btn" onClick={() => resetBuiltin(item)}>
                          恢复默认
                        </button>
                      ) : null}
                      {!item.builtin ? (
                        <button
                          type="button"
                          className="prompt-link-btn danger"
                          onClick={() => setDeleting(item)}
                        >
                          删除
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {item.description ? <div className="prompt-item-desc">{item.description}</div> : null}
                  <div className="prompt-item-body">{item.instruction}</div>
                </div>
              );
            })}
          </div>
          <p className="backup-hint">
            修改会立即保存在本机，回到写作页重新进入作品后生效。动作名称最多 {PROMPT_NAME_MAX} 字，适合在手机工具栏上点按。
          </p>
        </div>
      </div>

      {draft ? (
        <PromptEditorDialog
          draft={draft}
          onCancel={() => setDraft(null)}
          onSave={saveDraft}
        />
      ) : null}

      {deleting ? (
        <div className="dialog-overlay" onClick={() => setDeleting(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>删除提示词</h3>
            <p className="dialog-message">
              确定删除自定义动作「{deleting.name}」吗？删除后不会再出现在选区工具栏。
            </p>
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => setDeleting(null)}>
                取消
              </button>
              <button type="button" className="danger-solid setting-action-btn" onClick={confirmDelete}>
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
