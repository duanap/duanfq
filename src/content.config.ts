import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const blog = defineCollection({
  loader: glob({ pattern: "*.md", base: "./src/content/blog" }),
  schema: z.object({
    title: z.string().min(1),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    description: z.string().min(1),
    publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    category: z.enum(["设计", "开发", "随笔"]),
    tags: z.array(z.string().min(1)).min(1),
    cover: z.string(),
    featured: z.boolean(),
    draft: z.boolean(),
  }),
});
export const collections = { blog };
