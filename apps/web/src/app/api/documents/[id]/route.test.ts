import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { GET } from "./route";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const id = "f7400000-0000-4000-8000-000000000001";
const storagePath = `org/workspace/${id}/_Q3_final_.pdf`;

/** The real storage client against a fake server, so its own URL encoding is exercised. */
const { storage } = createSupabaseClient("http://storage.test", "anon-key", {
  global: {
    fetch: async () => Response.json({ signedURL: `/object/sign/workspace-documents/${storagePath}?token=signed-token` }),
  },
});

function fakeClient(fileName: string) {
  const document = { id, file_name: fileName, storage_path: storagePath };
  const query = (result: unknown) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => result,
      then: (resolve: (value: unknown) => unknown) => resolve(result),
    };
    return builder;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: "user" } } }) },
    storage,
    from: (table: string) => query(table === "documents" ? { data: document, error: null } : { count: 1, error: null }),
  };
}

describe("GET /api/documents/[id]", () => {
  it.each(["Звіт за Q3 (final).pdf", "R&D #1 + 100%.pdf", "report.pdf"])(
    "names the download %s",
    async (fileName) => {
      vi.mocked(createClient).mockResolvedValue(fakeClient(fileName) as unknown as Awaited<ReturnType<typeof createClient>>);

      const response = await GET(new Request(`http://localhost/api/documents/${id}`), { params: Promise.resolve({ id }) });
      const { data } = await response.json();
      const url = new URL(data.download_url);

      // Storage decodes the query once and puts the result into Content-Disposition.
      expect(url.searchParams.get("download")).toBe(fileName);
      expect(url.searchParams.get("token")).toBe("signed-token");
      expect(url.pathname).toBe(`/storage/v1/object/sign/workspace-documents/${storagePath}`);
    },
  );
});
