export interface ModelInfo {
  id: string;
  name: string;
  description: string;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  inputPrice: string;
  outputPrice: string;
  freeTier: boolean;
  thinkingLevels: string[];
  category: string;
  featured: boolean;
  // Set only for models that come from a custom OpenAI-compatible provider.
  provider?: string;
  reasoning?: boolean;
  image?: boolean;
}

// Full content of a file write / edit, kept so the file viewer can show more than the short preview.
export interface EditView { kind: "write" | "edit"; path: string; content?: string; oldText?: string; newText?: string; startLine?: number }

export type ToolStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export type MessagePart =
  | { type: "text"; text: string }
  | { type: "thought"; seconds: number; summary?: string }
  | { type: "tool"; id: string; name: string; title: string; status: ToolStatus; input?: string; output?: string; summary?: string; open?: boolean; edit?: EditView };

// An assistant message is an ordered timeline of text and real tool activity.
export interface ChatMessage {
  role: "user" | "assistant";
  parts: MessagePart[];
  model?: string;
  error?: string;
  stopped?: boolean;
  compaction?: boolean;
}

export interface Conversation { id: string; title: string; messages: ChatMessage[] }
export interface ConversationMeta { id: string; title: string; updatedAt: number; count: number }

export const THINKING_LABELS: Record<string, string> = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
};

export function thinkingDefault(model: ModelInfo | undefined): string {
  if (!model?.thinkingLevels.length) return "";
  // Fastest level by default: "medium" thinking adds seconds before the first word appears.
  return model.thinkingLevels[0];
}
