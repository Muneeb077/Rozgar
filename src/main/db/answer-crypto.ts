/**
 * B4-X01: field-level encryption of screening answers (SECURITY §4.1). Every `answer` row's text and
 * AI citations are AES-256-GCM blobs made with the Profile's field cipher (`field-crypto.ts`), so a
 * sponsorship / salary / self-ID answer copied from the Profile stays protected in a decrypted dump.
 *
 * AAD binds a blob to its column and application (`answer.answer:<applicationId>`,
 * `answer.sentences:<applicationId>`): a blob copied to another application or column fails to open.
 *
 * Rows stored before migration 0008 hold plain text (SQLite keeps the TEXT storage class through the
 * table copy). `encryptPlaintextAnswers` converts them once at startup: a value whose storage class is
 * `blob` is ciphertext and is left alone (never encrypted twice); any other value is plaintext and is
 * encrypted in place. It is idempotent and runs in one transaction, so no row is lost or half-converted.
 */
import type { DraftSentence } from '../../shared/contracts';
import type { SqliteConnection } from './client';
import type { FieldCipher } from './field-crypto';

export const answerAad = (applicationId: number): string => `answer.answer:${applicationId}`;
export const sentencesAad = (applicationId: number): string => `answer.sentences:${applicationId}`;

export interface AnswerCodec {
  sealAnswer(applicationId: number, text: string): Buffer;
  /** '' when the blob cannot be opened (or is not a blob). */
  openAnswer(applicationId: number, stored: unknown): string;
  sealSentences(applicationId: number, sentences: readonly DraftSentence[] | null | undefined): Buffer | null;
  /** null when absent or unreadable. */
  openSentences(applicationId: number, stored: unknown): DraftSentence[] | null;
}

const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;

export function createAnswerCodec(cipher: FieldCipher): AnswerCodec {
  return {
    sealAnswer: (id, text) => cipher.encrypt(text, answerAad(id)),
    openAnswer(id, stored) {
      if (!isBytes(stored)) return '';
      try {
        return cipher.decrypt(stored, answerAad(id));
      } catch {
        return '';
      }
    },
    sealSentences: (id, sentences) => (sentences ? cipher.encrypt(JSON.stringify(sentences), sentencesAad(id)) : null),
    openSentences(id, stored) {
      if (!isBytes(stored)) return null;
      try {
        const v = JSON.parse(cipher.decrypt(stored, sentencesAad(id))) as unknown;
        return Array.isArray(v) ? (v as DraftSentence[]) : null;
      } catch {
        return null;
      }
    },
  };
}

interface RawAnswerRow {
  id: number;
  applicationId: number;
  /** A SQLite value: BLOB (ciphertext) or, before conversion, TEXT (a number only if hand-edited). */
  answer: Uint8Array | string | number | bigint | null;
  sentences: Uint8Array | string | number | bigint | null;
}

/**
 * Encrypts every plaintext answer value left by a pre-0008 database (startup, after migrations).
 * Returns how many rows were converted (0 on every later start).
 */
export function encryptPlaintextAnswers(sqlite: SqliteConnection, cipher: FieldCipher): number {
  const rows = sqlite
    .prepare(
      `SELECT id, application_id AS applicationId, answer, sentences FROM answer
       WHERE typeof(answer) <> 'blob' OR (sentences IS NOT NULL AND typeof(sentences) <> 'blob')`,
    )
    .all() as RawAnswerRow[];
  if (rows.length === 0) return 0;
  const update = sqlite.prepare('UPDATE answer SET answer = ?, sentences = ? WHERE id = ?');
  sqlite.transaction(() => {
    for (const r of rows) {
      const answer = isBytes(r.answer) ? r.answer : cipher.encrypt(String(r.answer ?? ''), answerAad(r.applicationId));
      const sentences =
        r.sentences === null || r.sentences === undefined
          ? null
          : isBytes(r.sentences)
            ? r.sentences
            : cipher.encrypt(String(r.sentences), sentencesAad(r.applicationId));
      update.run(answer, sentences, r.id);
    }
  })();
  // The plaintext may still sit in the WAL file: fold it into the (SQLCipher) database and truncate it.
  sqlite.pragma('wal_checkpoint(TRUNCATE)');
  return rows.length;
}
