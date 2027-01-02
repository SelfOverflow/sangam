import { z } from "zod";
import { hasControlChars, YOUTUBE_VIDEO_ID_PATTERN } from "./youtube";

export const RoleSchema = z.enum(["HOST", "MOD", "VIEWER"]);
export type Role = z.infer<typeof RoleSchema>;

export const PlaybackStateSchema = z.enum(["PLAYING", "PAUSED"]);

export const VideoIdSchema = z.string().regex(YOUTUBE_VIDEO_ID_PATTERN);
export const NonNegativeFiniteNumberSchema = z.number().finite().nonnegative();

export const HttpsUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    if (hasControlChars(value)) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Expected https URL without credentials");

function hasUnsafeTextChars(value: string): boolean {
  if (hasControlChars(value)) return true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

export const TitleSchema = z
  .string()
  .max(120)
  .trim()
  .min(1)
  .refine((v) => !hasUnsafeTextChars(v), "Invalid characters");
export const UsernameSchema = z.string().max(40).trim().min(1);
export const ChatTextSchema = z
  .string()
  .max(500)
  .trim()
  .min(1)
  .refine((v) => !hasUnsafeTextChars(v), "Invalid characters");
export const IdSchema = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const InviteHashSchema = z.string().regex(/^[a-fA-F0-9]{64}$/);

export const CreateChannelRequestSchema = z.strictObject({
  title: TitleSchema,
  hostOnly: z.boolean(),
  permanentChat: z.boolean(),
});
export type CreateChannelRequest = z.infer<typeof CreateChannelRequestSchema>;

export const QueueItemSchema = z.strictObject({
  videoId: VideoIdSchema,
  title: TitleSchema,
  position: z.number().finite(),
  addedBy: IdSchema,
});
export type QueueItem = z.infer<typeof QueueItemSchema>;

export const ChannelMetaSchema = z.strictObject({
  channelId: IdSchema,
  creatorId: IdSchema,
  title: TitleSchema,
  hostOnly: z.boolean(),
  permanentChat: z.boolean(),
  videoId: VideoIdSchema.nullable(),
  state: PlaybackStateSchema,
  positionSec: NonNegativeFiniteNumberSchema,
  updatedAtMs: NonNegativeFiniteNumberSchema,
});
export type ChannelMeta = z.infer<typeof ChannelMetaSchema>;

export const ChannelStateResponseSchema = z.strictObject({
  channel: ChannelMetaSchema,
  queue: z.array(QueueItemSchema),
  currentPosition: NonNegativeFiniteNumberSchema,
});
export type ChannelStateResponse = z.infer<typeof ChannelStateResponseSchema>;

export const CreateInviteResponseSchema = z.strictObject({
  inviteToken: z.string().max(256).trim().min(1),
  expiresAt: z.number().int().positive(),
});
export type CreateInviteResponse = z.infer<typeof CreateInviteResponseSchema>;

export const InviteParamsSchema = z.strictObject({
  hash: InviteHashSchema,
});
export type InviteParams = z.infer<typeof InviteParamsSchema>;

const NullablePositionSchema = z.number().finite().nullable();

const hasOrderedQueueBounds = (msg: {
  action: string;
  prevPosition?: number | null;
  nextPosition?: number | null;
}): boolean =>
  msg.prevPosition === undefined ||
  msg.nextPosition === undefined ||
  msg.prevPosition === null ||
  msg.nextPosition === null ||
  msg.prevPosition < msg.nextPosition;

const SyncMessageUnionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("PLAY"),
    positionSec: NonNegativeFiniteNumberSchema,
  }),
  z.strictObject({
    action: z.literal("PAUSE"),
    positionSec: NonNegativeFiniteNumberSchema,
  }),
  z.strictObject({
    action: z.literal("SEEK"),
    seekSec: NonNegativeFiniteNumberSchema,
  }),
  z.strictObject({
    action: z.literal("QUEUE_ADD"),
    videoId: VideoIdSchema,
    title: TitleSchema,
    prevPosition: NullablePositionSchema,
    nextPosition: NullablePositionSchema,
  }),
  z.strictObject({
    action: z.literal("QUEUE_REMOVE"),
    videoId: VideoIdSchema,
    position: z.number().finite(),
  }),
  z.strictObject({
    action: z.literal("QUEUE_REORDER"),
    videoId: VideoIdSchema,
    fromPosition: z.number().finite(),
    prevPosition: NullablePositionSchema,
    nextPosition: NullablePositionSchema,
  }),
  z.strictObject({
    action: z.literal("QUEUE_CLEAR"),
  }),
]);
export const SyncMessageSchema = SyncMessageUnionSchema.refine(
  hasOrderedQueueBounds,
  "prevPosition must be less than nextPosition",
);
export type SyncMessage = z.infer<typeof SyncMessageSchema>;

export const ChatMessageInputSchema = z.strictObject({
  action: z.literal("SEND_MESSAGE"),
  text: ChatTextSchema,
});
export type ChatMessageInput = z.infer<typeof ChatMessageInputSchema>;

export const ChatMessageEventSchema = z.strictObject({
  msgId: IdSchema,
  senderId: IdSchema,
  username: UsernameSchema,
  avatarUrl: HttpsUrlSchema.nullable(),
  text: ChatTextSchema,
  createdAtMs: NonNegativeFiniteNumberSchema,
});
export type ChatMessageEvent = z.infer<typeof ChatMessageEventSchema>;

export const WebSocketMessageSchema = z
  .discriminatedUnion("action", [
    ...SyncMessageUnionSchema.options,
    ChatMessageInputSchema,
  ])
  .refine(hasOrderedQueueBounds, "prevPosition must be less than nextPosition");
export type WebSocketMessage = z.infer<typeof WebSocketMessageSchema>;
