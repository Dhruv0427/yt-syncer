import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { privateIpv4Schema } from "@yt-syncer/shared";

dotenv.config({ path: fileURLToPath(new URL("../../../../.env", import.meta.url)) });

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default("0.0.0.0"),
  MOBILE_PORT: z.coerce.number().int().min(1).max(65535).default(5173),
  LAN_IP: privateIpv4Schema.optional(),
  EXTENSION_ID: z.string().regex(/^[a-p]{32}$/).optional(),
  YOUTUBE_API_KEY: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
});

export const config = schema.parse(process.env);
