"use node";

import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";

const ADMIN_EMAIL = "soliamanmagbari@gmail.com";
const platformValidator = v.union(
  v.literal("windows-x64"),
  v.literal("macos-arm64"),
  v.literal("macos-x64"),
);

type Platform = "windows-x64" | "macos-arm64" | "macos-x64";

async function requireAdmin(ctx: { auth: { getUserIdentity(): Promise<{ email?: string } | null> } }) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity || identity.email?.toLowerCase() !== ADMIN_EMAIL) {
    throw new Error("Administrator access is required.");
  }
}

function awsConfig() {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
  const region = process.env.AWS_REGION?.trim() || "us-east-1";
  const bucket = process.env.AWS_RELEASE_BUCKET?.trim();
  const publicBaseUrl = process.env.AWS_RELEASE_PUBLIC_BASE_URL?.trim().replace(/\/+$/u, "");
  if (!accessKeyId || !secretAccessKey || !bucket || !publicBaseUrl?.startsWith("https://")) {
    throw new Error("AWS release publishing is not configured.");
  }
  return {
    bucket,
    publicBaseUrl,
    client: new S3Client({
      region,
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}

function releaseVersion(tag: string) {
  return tag.replace(/^v/u, "");
}

function platformDirectory(platform: Platform) {
  if (platform === "windows-x64") return "windows";
  if (platform === "macos-arm64") return "macos/arm64";
  return "macos/x64";
}

function releaseKey(tag: string, platform: Platform, name: string) {
  return `releases/${releaseVersion(tag)}/${platformDirectory(platform)}/${name}`;
}

function publicUrl(baseUrl: string, key: string) {
  return `${baseUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export const createUploadUrl = action({
  args: { id: v.id("releases"), name: v.string(), platform: platformValidator },
  returns: v.object({ uploadUrl: v.string(), key: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const file = await ctx.runQuery(internal.releases.getDraftForAwsUpload, args);
    if (!file) throw new Error("The release file is not part of an active draft.");
    const { bucket, client } = awsConfig();
    const key = releaseKey(file.tag, file.platform, file.name);
    const expiresIn = 60 * 60;
    const uploadUrl = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: file.contentType,
        CacheControl: "public, max-age=31536000, immutable",
      }),
      { expiresIn },
    );
    return { uploadUrl, key, expiresAt: Date.now() + expiresIn * 1_000 };
  },
});

export const publish = action({
  args: { id: v.id("releases") },
  returns: v.object({ version: v.string(), publishedAt: v.number(), fileCount: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const release = await ctx.runQuery(internal.releases.getDraftForAwsPublish, args);
    if (!release) throw new Error("The AWS release draft is missing or already published.");
    const { bucket, client, publicBaseUrl } = awsConfig();
    const files = release.files.map((file) => ({
      ...file,
      awsKey: releaseKey(release.tag, file.platform, file.name),
    }));

    await Promise.all(files.map(async (file) => {
      const object = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: file.awsKey }));
      if (object.ContentLength !== file.size) {
        throw new Error(`AWS upload size mismatch for ${file.name}.`);
      }
    }));

    const publishedAt = Date.now();
    const manifest = {
      schemaVersion: 1,
      id: release.id,
      version: releaseVersion(release.tag),
      name: release.name,
      channel: release.channel,
      changelog: release.changelog,
      publishedAt: new Date(publishedAt).toISOString(),
      files: files.map((file) => ({
        name: file.name,
        platform: file.platform,
        size: file.size,
        contentType: file.contentType,
        sha256: file.sha256,
        key: file.awsKey,
        url: publicUrl(publicBaseUrl, file.awsKey),
      })),
    };
    const body = JSON.stringify(manifest, null, 2);
    const version = releaseVersion(release.tag);
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: `releases/${version}/manifest.json`,
      Body: body,
      ContentType: "application/json; charset=utf-8",
      CacheControl: "public, max-age=31536000, immutable",
    }));
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: "releases/latest.json",
      Body: body,
      ContentType: "application/json; charset=utf-8",
      CacheControl: "no-store, max-age=0",
    }));

    await ctx.runMutation(internal.releases.publishAwsInternal, {
      id: release.id,
      files: files.map((file) => ({ name: file.name, platform: file.platform, awsKey: file.awsKey })),
    });
    return { version, publishedAt, fileCount: files.length };
  },
});
