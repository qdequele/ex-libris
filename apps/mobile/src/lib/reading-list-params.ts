import { z } from 'zod';

/** A book to put in a list. */
export type ListBook = {
  workKey: string;
  title: string;
  authors: readonly string[];
  coverUrl: string | null;
};

/** Route params carry the books of "Ajouter à une liste" as one JSON string, checked on arrival. */
const ListBooksSchema = z
  .array(
    z.object({
      workKey: z.string().min(1),
      title: z.string().min(1),
      authors: z.array(z.string()),
      coverUrl: z.string().nullable(),
    }),
  )
  .max(200);

export function encodeListBooks(books: readonly ListBook[]): string {
  return JSON.stringify(
    books.map(({ workKey, title, authors, coverUrl }) => ({
      workKey,
      title,
      authors: [...authors],
      coverUrl,
    })),
  );
}

export function decodeListBooks(param: string | undefined): ListBook[] {
  if (!param) return [];
  try {
    const parsed = ListBooksSchema.safeParse(JSON.parse(param));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
