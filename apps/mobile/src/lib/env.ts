import { z } from 'zod';

const EnvSchema = z.object({
  EXPO_PUBLIC_SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
});

// EXPO_PUBLIC_* variables are inlined at build time only when read as literal
// `process.env.NAME` accesses, so they are listed one by one.
const result = EnvSchema.safeParse({
  EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
});

if (!result.success) {
  const problems = result.error.issues
    .map(
      (issue) =>
        `- ${issue.path.join('.')}: ${issue.input === undefined ? 'missing' : issue.message}`,
    )
    .join('\n');
  throw new Error(
    `Invalid environment configuration:\n${problems}\n` +
      'Copy apps/mobile/.env.example to apps/mobile/.env.local, fill it in, then restart Metro.',
  );
}

export const env = result.data;
