import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { POST } from "./route";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const workspace = { id: "f7300000-0000-4000-8000-000000000001", organization_id: "f7200000-0000-4000-8000-000000000001" };
const userId = "f7100000-0000-4000-8000-000000000001";

const storage = { upload: vi.fn(), remove: vi.fn() };
const insert = vi.fn();
let insertError: { code: string } | null;

/** Just enough of the Supabase client for this route: one workspace, no duplicates. */
function fakeClient() {
  const found = (data: unknown) => {
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data, error: null }) };
    return query;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: userId } } }) },
    rpc: async () => ({ data: true, error: null }),
    storage: { from: () => storage },
    from: (table: string) =>
      table === "workspaces"
        ? found(workspace)
        : {
            ...found(null),
            insert: (row: Record<string, unknown>) => {
              insert(row);
              return { select: () => ({ single: async () => ({ data: insertError ? null : row, error: insertError }) }) };
            },
          },
  };
}

function uploadRequest(name: string) {
  const form = new FormData();
  form.set("workspaceId", workspace.id);
  form.set("file", new File(["%PDF-1.4\n%%EOF\n"], name, { type: "application/pdf" }));
  return new Request("http://localhost/api/documents/upload", { method: "POST", body: form });
}

describe("POST /api/documents/upload", () => {
  beforeEach(() => {
    vi.mocked(createClient).mockResolvedValue(fakeClient() as unknown as Awaited<ReturnType<typeof createClient>>);
    storage.upload.mockReset().mockResolvedValue({ error: null });
    storage.remove.mockReset().mockResolvedValue({ error: null });
    insert.mockReset();
    insertError = null;
  });

  it("keeps the original file name and stores the file under an ASCII key", async () => {
    const response = await POST(uploadRequest("Звіт за Q3 (final).pdf"));

    expect(response.status).toBe(201);
    const row = insert.mock.calls[0][0];
    expect(row.file_name).toBe("Звіт за Q3 (final).pdf");
    const prefix = `${workspace.organization_id}/${workspace.id}/${row.id}/`;
    expect(row.storage_path.startsWith(prefix)).toBe(true);
    expect(row.storage_path.slice(prefix.length)).toMatch(/^[\w.-]+\.pdf$/);
    expect(storage.upload).toHaveBeenCalledWith(row.storage_path, expect.anything(), expect.anything());
  });

  it("removes the stored file when the row is rejected", async () => {
    insertError = { code: "23514" };

    const response = await POST(uploadRequest("Звіт за Q3 (final).pdf"));

    expect(response.status).toBe(400);
    expect(storage.remove).toHaveBeenCalledWith([storage.upload.mock.calls[0][0]]);
  });
});
