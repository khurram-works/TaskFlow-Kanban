import { authenticatedApiFetch } from "./api";

export const sprintListKey = "/api/v1/sprints";
const timeoutMs = 10_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type SprintInput = { name: string; start_date: string; end_date: string };
export type Sprint = SprintInput & { id: string };
export type SprintRow =
  | { kind: "saved"; sprint: Sprint }
  | { kind: "pending"; key: string; sprint: SprintInput };

export class SprintHttpError extends Error {
  constructor(readonly status: number) {
    super("The sprint request was not successful.");
  }
}

const createRejections: Readonly<Record<number, string>> = {
  400: "Check the sprint name and dates, then try again.",
  401: "Sign in again to create a sprint.",
  403: "You do not have permission to create a sprint.",
  409: "The sprint conflicts with existing data. Review the list before trying again.",
  429: "Too many requests. Please try again later.",
};

export function confirmedCreateRejection(error: unknown) {
  return error instanceof SprintHttpError ? createRejections[error.status] : undefined;
}

function isDateOnly(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateSprintInput(input: SprintInput): { value: SprintInput } | { error: string } {
  const name = input.name.trim();
  if (!name || name.includes("\0")) return { error: "Enter a valid sprint name." };
  if (!isDateOnly(input.start_date) || !isDateOnly(input.end_date)) {
    return { error: "Enter valid start and end dates." };
  }
  if (input.end_date <= input.start_date) return { error: "End date must be after start date." };
  return { value: { name, start_date: input.start_date, end_date: input.end_date } };
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function parseSprint(value: unknown): Sprint {
  if (!value || typeof value !== "object" || !("sprint" in value)) {
    throw new Error("Invalid sprint response.");
  }
  const sprint = value.sprint;
  if (!sprint || typeof sprint !== "object" || !("id" in sprint) || typeof sprint.id !== "string" ||
    !uuid.test(sprint.id) || !("name" in sprint) || typeof sprint.name !== "string" || !sprint.name.trim() ||
    !("start_date" in sprint) || !isTimestamp(sprint.start_date) ||
    !("end_date" in sprint) || !isTimestamp(sprint.end_date)) {
    throw new Error("Invalid sprint response.");
  }
  return { id: sprint.id, name: sprint.name, start_date: sprint.start_date, end_date: sprint.end_date };
}

export function parseSprintList(value: unknown): SprintRow[] {
  if (!Array.isArray(value)) throw new Error("Invalid sprint list response.");
  return value.map((row) => ({ kind: "saved", sprint: parseSprint(row) }));
}

export function reconcileCreatedSprint(sprint: Sprint, rows: SprintRow[] = []): SprintRow[] {
  return [...rows.filter((row) => row.kind === "saved" && row.sprint.id !== sprint.id), { kind: "saved", sprint }];
}

export async function fetchSprintList(scopeSignal: AbortSignal): Promise<SprintRow[]> {
  const signal = AbortSignal.any([scopeSignal, AbortSignal.timeout(timeoutMs)]);
  const response = await authenticatedApiFetch(sprintListKey, { cache: "no-store", signal });
  if (response.status !== 200) throw new SprintHttpError(response.status);
  const rows = parseSprintList(await response.json());
  signal.throwIfAborted();
  return rows;
}

export async function createSprint(input: SprintInput, scopeSignal: AbortSignal): Promise<Sprint> {
  const signal = AbortSignal.any([scopeSignal, AbortSignal.timeout(timeoutMs)]);
  const { name, start_date, end_date } = input;
  const response = await authenticatedApiFetch(sprintListKey, {
    method: "POST",
    body: JSON.stringify({ name, start_date, end_date }),
    cache: "no-store",
    redirect: "error",
    signal,
  }, { replayOnUnauthorized: false });
  if (response.status !== 201) throw new SprintHttpError(response.status);
  const sprint = parseSprint(await response.json());
  signal.throwIfAborted();
  return sprint;
}
