import { requestWithRetry, type RetryOptions } from "../http/request.js";

export interface SignNowUser {
  email: string;
  [key: string]: unknown;
}

export interface SignNowTemplate {
  id: string;
  name: string;
}

interface FolderListResponse {
  folders?: Array<{ id: string; name: string }>;
}

interface FolderResponse {
  documents?: Array<{ id: string; document_name: string; template?: boolean }>;
}

export interface SignNowClientOptions {
  baseUrl: string;
  /** Provee un access token vigente; en forceRefresh fuerza el refresh. */
  getToken: (opts?: { forceRefresh?: boolean }) => Promise<string>;
  retry?: RetryOptions;
}

export class SignNowClient {
  constructor(private readonly opts: SignNowClientOptions) {}

  private async get<T>(path: string): Promise<T> {
    const doFetch = async (forceRefresh: boolean): Promise<Response> => {
      const token = await this.opts.getToken(forceRefresh ? { forceRefresh: true } : undefined);
      return requestWithRetry(
        `${this.opts.baseUrl}${path}`,
        { method: "GET", headers: { Authorization: `Bearer ${token}` } },
        this.opts.retry
      );
    };

    let res = await doFetch(false);
    if (res.status === 401) {
      res = await doFetch(true); // token vencido: refrescar y reintentar una vez
    }
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      const safe = raw
        .slice(0, 300)
        .replace(/"(access_token|refresh_token)"\s*:\s*"[^"]*"/g, '"$1":"[redacted]"');
      throw new Error(`SignNow GET ${path} falló (${res.status}): ${safe}`);
    }
    return (await res.json()) as T;
  }

  async getUser(): Promise<SignNowUser> {
    return this.get<SignNowUser>("/user");
  }

  async listTemplates(): Promise<SignNowTemplate[]> {
    const root = await this.get<FolderListResponse>("/user/folder");
    const templatesFolder = root.folders?.find((f) => f.name === "Templates");
    if (!templatesFolder) return [];

    const folder = await this.get<FolderResponse>(`/folder/${templatesFolder.id}`);
    return (folder.documents ?? [])
      .filter((d) => d.template === true)
      .map((d) => ({ id: d.id, name: d.document_name }));
  }
}
