export const APPLY_REQUEST = 'jobs-finder:apply-request';
export const APPLY_RESPONSE = 'jobs-finder:apply-response';

export const APPLY_ATTENTION = 'jobs-finder:apply-attention';

export interface ApplyAttention {
  type: typeof APPLY_ATTENTION;
  attemptId: string;
  title: string;
  body: string;
}

export type FieldKind =
  | 'text'
  | 'textarea'
  | 'date'
  | 'choice'
  | 'choices'
  | 'checkbox'
  | 'lookup'
  | 'file'
  | 'password';

export interface FormField {
  id: string;
  kind: FieldKind;
  label: string;
  required: boolean;
  options: string[];
  value: string;
}

export interface PageButton {
  id: string;
  label: string;
  inForm?: boolean;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  fields: FormField[];
  buttons: PageButton[];
  frames: string[];
  errors: string[];
  challenge: boolean;
  modal?: boolean;
}

export interface PageGlance {
  text: string;
  applyLink: string | null;
  easyApply: boolean;
  values: Record<string, string>;
}

export interface BrowserState extends PageGlance {
  url: string;
  signedIn: boolean;
}

export interface ApplyCommands {
  open: { args: { url: string }; result: { url: string } };
  snapshot: { args: Record<string, never>; result: PageSnapshot };
  state: { args: Record<string, never>; result: BrowserState };
  fill: { args: { id: string; value: string }; result: string };
  attach: { args: { id: string; role: string; fileName: string }; result: string };
  press: { args: { id: string }; result: null };
  close: { args: Record<string, never>; result: null };
}

export type ApplyCommand = keyof ApplyCommands;

export interface ApplyRequest {
  type: typeof APPLY_REQUEST;
  id: number;
  attemptId: string;
  command: ApplyCommand;
  args: unknown;
}

export type ApplyResponse = { type: typeof APPLY_RESPONSE; id: number } & (
  | { ok: true; result: unknown }
  | { ok: false; error: string }
);

export type AnswerSource = 'saved' | 'cv' | 'draft' | 'file' | 'blank' | 'missing';

export interface FieldQuestion {
  id: string;
  kind: Exclude<FieldKind, 'file' | 'password'>;
  options: string[];
  refused: number;
}

export type GivenAnswers = Record<string, { question: string; value: string; at: number }>;

export interface AttemptField {
  label: string;
  required: boolean;
  value: string;
  source: AnswerSource;
  ask?: FieldQuestion;
}
