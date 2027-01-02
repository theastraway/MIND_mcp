/** Where sealed uid → MIND key bindings live. */
export interface BindingStore {
  get(id: string): Promise<string | null>;
  put(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
}

export class MemoryStore implements BindingStore {
  private m = new Map<string, string>();
  async get(id: string) {
    return this.m.get(id) ?? null;
  }
  async put(id: string, value: string) {
    this.m.set(id, value);
  }
  async delete(id: string) {
    this.m.delete(id);
  }
}

/**
 * Vercel Blob store (private access). Values are already AES-GCM sealed and
 * paths are HMAC-derived, so nothing readable is ever stored.
 */
export class VercelBlobStore implements BindingStore {
  constructor(private token?: string) {}

  private path(id: string) {
    return `bindings/${id}.txt`;
  }

  async get(id: string) {
    const { get, BlobNotFoundError } = await import("@vercel/blob");
    try {
      const res = await get(this.path(id), { access: "private", useCache: false, token: this.token });
      if (!res || res.statusCode !== 200 || !res.stream) return null;
      const text = await new Response(res.stream).text();
      return text || null;
    } catch (err) {
      if (err instanceof BlobNotFoundError) return null;
      throw err;
    }
  }

  async put(id: string, value: string) {
    const { put } = await import("@vercel/blob");
    await put(this.path(id), value, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "text/plain",
      token: this.token,
    });
  }

  async delete(id: string) {
    const { del, BlobNotFoundError } = await import("@vercel/blob");
    try {
      await del(this.path(id), { token: this.token });
    } catch (err) {
      if (!(err instanceof BlobNotFoundError)) throw err;
    }
  }
}
