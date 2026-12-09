import type { DeterministicLintIssue } from '@referat-ai/document-model';
import type { ILanguageToolClient } from '../ports/clients.ts';

interface LanguageToolApiResponse {
  matches?: Array<{
    message?: string;
    offset?: number;
    length?: number;
    replacements?: Array<{ value?: string }>;
    rule?: { id?: string };
  }>;
}

export class NoopLanguageToolClient implements ILanguageToolClient {
  public async checkRussianGrammar(): Promise<DeterministicLintIssue[]> {
    return [];
  }
}

export class HttpLanguageToolClient implements ILanguageToolClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 5_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  public async checkRussianGrammar(
    text: string,
    nodeId: string,
  ): Promise<DeterministicLintIssue[]> {
    if (!text.trim()) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const params = new URLSearchParams({
        language: 'ru-RU',
        text,
      });
      const res = await fetch(`${this.baseUrl}/v2/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: controller.signal,
      });
      if (!res.ok) {
        return [];
      }
      const data = (await res.json()) as LanguageToolApiResponse;
      return (data.matches ?? []).map((m, idx) => ({
        id: `lt.${nodeId}.${m.rule?.id ?? 'rule'}.${idx}`,
        tool: 'languagetool',
        severity: 'warning',
        nodeId,
        ...(typeof m.offset === 'number' ? { offset: m.offset } : {}),
        ...(typeof m.length === 'number' ? { length: m.length } : {}),
        message: m.message ?? 'Предупреждение грамматики.',
        suggestions: (m.replacements ?? [])
          .map((r) => r.value)
          .filter((v): v is string => typeof v === 'string' && v.length > 0)
          .slice(0, 5),
      }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}
