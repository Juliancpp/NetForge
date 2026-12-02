import { ClassroomAdmissionSchema, ClassroomInfoSchema } from "../api/types";

export class ClassroomApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ClassroomApiError";
  }
}

async function jsonRequest(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: "application/json", "Content-Type": "application/json" },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && typeof body === "object" && "detail" in body
        ? String(body.detail)
        : `Server returned HTTP ${response.status}`;
    throw new ClassroomApiError(detail, response.status);
  }
  return body;
}

export async function getClassroomInfo(serverRestUrl: string) {
  return ClassroomInfoSchema.parse(
    await jsonRequest(`${serverRestUrl}/api/v1/classroom`),
  );
}

export async function requestAdmission(
  serverRestUrl: string,
  input: { node_id: string; virtual_mac: string; code: string | null },
) {
  return ClassroomAdmissionSchema.parse(
    await jsonRequest(`${serverRestUrl}/api/v1/classroom/admissions`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  );
}
