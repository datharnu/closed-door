// Box: every closed room's signed record is filed to a "Closed Door deal records" folder
// through the Box connector (the Sprite never holds a Box token).

export class BoxFiler {
  readonly base: string;
  readonly folderName: string;
  #folderId: string | null = null;
  constructor(gatewayBase: string, folderName = "Closed Door deal records") {
    this.base = gatewayBase.replace(/\/$/, "");
    this.folderName = folderName;
  }

  async #json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.base}${path}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`box ${method} ${path} -> ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as T;
  }

  async folder(): Promise<string> {
    if (this.#folderId) return this.#folderId;
    const items = await this.#json<{ entries: { type: string; id: string; name: string }[] }>("GET", "/2.0/folders/0/items?limit=1000");
    const hit = items.entries.find((e) => e.type === "folder" && e.name === this.folderName);
    this.#folderId = hit?.id ?? (await this.#json<{ id: string }>("POST", "/2.0/folders", { name: this.folderName, parent: { id: "0" } })).id;
    return this.#folderId;
  }

  /** Upload one file (attributes must precede the file part). */
  async upload(name: string, content: string, type = "application/json"): Promise<{ id: string; name: string }> {
    const fd = new FormData();
    fd.append("attributes", JSON.stringify({ name, parent: { id: await this.folder() } }));
    fd.append("file", new Blob([content], { type }), name);
    const res = await fetch(`${this.base}/upload/files/content`, { method: "POST", body: fd, signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`box upload -> ${res.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    const f = j.entries?.[0] ?? j;
    return { id: f.id, name: f.name };
  }
}
