import type { ChatMessage } from "./modelClient";
import {
  DEFAULT_SYSTEM_PROMPT,
  hasPromptPlaceholders,
  renderPromptTemplate,
  type PromptItem,
} from "./promptLibrary";

export type AiWritingContext = {
  workTitle: string;
  chapterTitle: string;
  selectedText: string;
  contextBefore: string;
  contextAfter: string;
};

function metadataParts(ctx: AiWritingContext): string[] {
  const parts: string[] = [];
  if (ctx.workTitle.trim()) parts.push(`作品：《${ctx.workTitle.trim()}》`);
  if (ctx.chapterTitle.trim()) parts.push(`章节：${ctx.chapterTitle.trim()}`);
  return parts;
}

function contextParts(ctx: AiWritingContext): string[] {
  const parts = metadataParts(ctx);
  if (ctx.contextBefore.trim()) parts.push(`【上文参考】\n${ctx.contextBefore.trim()}`);
  return parts;
}

function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

/** 按提示词库条目构造一次写作辅助请求；styleGuide 为当前启用的行文偏好摘要。 */
export function buildAiMessages(
  item: PromptItem,
  ctx: AiWritingContext,
  styleGuide = "",
): ChatMessage[] {
  const selected = ctx.selectedText.trim();
  const system = item.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT;
  const guide = styleGuide.trim();
  let user: string;

  if (hasPromptPlaceholders(item.instruction)) {
    const rendered = renderPromptTemplate(item.instruction, {
      text: selected,
      before: clip(ctx.contextBefore.trim(), 1400),
      after: clip(ctx.contextAfter.trim(), 700),
      work: ctx.workTitle.trim(),
      chapter: ctx.chapterTitle.trim(),
    });
    user = [...metadataParts(ctx), rendered, guide].filter(Boolean).join("\n\n");
  } else {
    const after = ctx.contextAfter.trim() ? `【下文参考】\n${ctx.contextAfter.trim()}` : "";
    user = [
      ...contextParts(ctx),
      `【需要处理的文本】\n${selected}`,
      after,
      guide,
      `【任务】\n${item.instruction.trim()}`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/** 构造对话式修改的多轮消息：保留原始选区，逐轮带入作者意见与上一版结果。 */
export function buildChatMessages(
  ctx: AiWritingContext,
  turns: { instruction: string; result: string }[],
  nextInstruction: string,
  styleGuide = "",
): ChatMessage[] {
  const selected = ctx.selectedText.trim();
  const systemPrompt = `${DEFAULT_SYSTEM_PROMPT} 你正在根据作者的意见反复修改一段小说正文，每次只输出修改后的完整正文，不要解释。`;
  const baseParts = [
    ...contextParts(ctx),
    `【需要修改的正文】\n${selected}`,
    ctx.contextAfter.trim() ? `【下文参考】\n${ctx.contextAfter.trim()}` : "",
    styleGuide.trim(),
  ].filter(Boolean);
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }];

  if (turns.length === 0) {
    messages.push({
      role: "user",
      content: `${baseParts.join("\n\n")}\n\n【修改意见】\n${nextInstruction.trim()}`,
    });
    return messages;
  }

  messages.push({
    role: "user",
    content: `${baseParts.join("\n\n")}\n\n【修改意见】\n${turns[0].instruction.trim()}`,
  });
  for (let i = 0; i < turns.length; i += 1) {
    messages.push({ role: "assistant", content: turns[i].result });
    if (i + 1 < turns.length) {
      messages.push({
        role: "user",
        content: `【进一步修改意见】\n${turns[i + 1].instruction.trim()}`,
      });
    }
  }
  messages.push({
    role: "user",
    content: `【进一步修改意见】\n${nextInstruction.trim()}`,
  });
  return messages;
}

/** 普通写作动作完成后，按当前行文偏好做一轮定向修正。 */
export function buildPreferenceRepairMessages(
  ctx: AiWritingContext,
  previousText: string,
  remainingHits: string,
  styleGuide: string,
): ChatMessage[] {
  const system = `${DEFAULT_SYSTEM_PROMPT} 你正在按作者的行文偏好做一轮定向修正，只输出修改后的完整正文。`;
  const parts = [
    ...metadataParts(ctx),
    `【上一版结果】\n${previousText.trim()}`,
    styleGuide.trim(),
    `【本地仍检测到的疑似命中（仅作提醒，请结合语境判断，不必机械替换）】\n${remainingHits}`,
    "【任务】\n在上一版的基础上做定点修正：只改命中项对应的句子、词语和必要的衔接句，未命中的段落与句子尽量逐字保留，不要借机整体重写或用另一种套话替换。保留原意、情节信息、人物口吻、叙事视角与篇幅，不新增设定或情节。只输出这一版完整正文，不要解释，不要加标题。",
  ].filter(Boolean);
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

/** 去掉模型偶尔附带的代码块围栏与首尾空白。 */
export function cleanAiText(raw: string): string {
  let text = raw.replace(/\r\n/g, "\n").trim();
  text = text.replace(/^```[a-zA-Z]*\s*\n?/, "").replace(/\n?```$/, "").trim();
  return text;
}
