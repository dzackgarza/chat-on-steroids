import { z } from "zod";
import type { Backend, RequestIds } from "./transport.js";

export type Attachment = { id: string; libraryFileId: string | null; name: string; mime: string; size: number };
export type Put = (url: string, mime: string, bytes: Uint8Array) => Promise<number>;

const created = z.object({ status: z.literal("success"), file_id: z.string(), upload_url: z.string().url() }).loose();
const refusal = z.object({ error_code: z.string().optional(), detail: z.union([z.string(), z.object({ message: z.string() })]).optional() }).loose();
const processed = z.array(z.object({ event: z.string(), extra: z.object({ metadata_object_id: z.string().optional() }).loose().nullable() }).loose())
  .transform(events => ({ completed: events.some(event => event.event === "file.processing.completed"),
    library: events.map(event => event.extra?.metadata_object_id).find(id => id !== undefined) ?? null }));

export const azurePut: Put = async (url, mime, bytes) => (await fetch(url, {
  method: "PUT", body: new Blob([new Uint8Array(bytes)]), signal: AbortSignal.timeout(300_000),
  headers: { "Content-Type": mime, "x-ms-blob-type": "BlockBlob", "x-ms-blob-content-type": mime },
})).status;

export async function uploadFile(backend: Backend, put: Put, file: { name: string; mime: string; bytes: Uint8Array }, ids: RequestIds):
  Promise<{ ok: true; attachment: Attachment } | { ok: false; reason: string }> {
  const trigger = "owner action: attach a file";
  const common = { entry_surface: "chat_composer", file_name: file.name, mime_type: file.mime, use_case: "my_files", library_persistence_mode: "opportunistic" };
  const entry = await backend(trigger, "POST", "/backend-api/files", ids, {
    ...common, file_size: file.bytes.byteLength, client_resolved_mime_type: file.mime, mime_resolution_source: "filename_extension",
    reset_rate_limits: false, supports_direct_azure_multipart: false, supports_web_upload_transport_layer: false,
    supports_direct_azure_multipart_connection_sharding: false, timezone_offset_min: new Date().getTimezoneOffset(), store_in_library: true,
  });
  const made = created.safeParse(entry.body);
  if (entry.status !== 200 || !made.success) {
    const detail = refusal.safeParse(entry.body).data;
    const words = detail?.error_code ?? (typeof detail?.detail === "string" ? detail.detail : detail?.detail?.message);
    return { ok: false, reason: `ChatGPT answered ${entry.status}${words ? `: ${words}` : ""}` };
  }
  const stored = await put(made.data.upload_url, file.mime, file.bytes);
  if (stored !== 201) return { ok: false, reason: `The file store answered ${stored} to the upload.` };
  const indexed = await backend(trigger, "POST", "/backend-api/files/process_upload_stream", ids, {
    ...common, file_id: made.data.file_id, index_for_retrieval: true, metadata: { store_in_library: true, is_project_thread: false },
  });
  const events = processed.safeParse(indexed.body).data;
  if (indexed.status !== 200 || !events?.completed) return { ok: false, reason: `ChatGPT answered ${indexed.status} to the processing of the file, with no completed event.` };
  return { ok: true, attachment: { id: made.data.file_id, libraryFileId: events.library, name: file.name, mime: file.mime, size: file.bytes.byteLength } };
}
