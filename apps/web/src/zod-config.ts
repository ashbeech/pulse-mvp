// Concept: work with the content security policy instead of loosening it. Zod can compile validators with
// `new Function`, which the policy blocks. This file is imported first, before any schema is created.
import { z } from 'zod';

z.config({ jitless: true });
