// Sparky Download Worker
// Serves the Sparky installer from R2 or falls back to a redirect URL.
//
// Setup:
//   1. npx wrangler r2 bucket create sparky-installer
//   2. Upload Sparky-0.0.28-x64.exe to the bucket
//   3. Uncomment the [[r2_buckets]] binding in wrangler.toml
//   4. npx wrangler deploy
//
// Without R2: set DOWNLOAD_REDIRECT_URL env var to the direct download URL

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const filename = "Sparky-0.0.28-x64.exe";

    // Try R2 first
    if (env.INSTALLER_BUCKET) {
      const object = await env.INSTALLER_BUCKET.get(filename);
      if (object) {
        const headers = new Headers();
        headers.set("Content-Type", "application/x-msdownload");
        headers.set("Content-Disposition", `attachment; filename="${filename}"`);
        headers.set("Content-Length", object.size);
        object.writeHttpMetadata(headers);
        return new Response(object.body, { headers });
      }
    }

    // Fallback to redirect URL
    const redirectUrl = env.DOWNLOAD_REDIRECT_URL;
    if (redirectUrl) {
      return Response.redirect(redirectUrl, 302);
    }

    return new Response(
      `Installer not available yet.

To set it up:
1. Upload the .exe to Cloudflare R2 (bucket: sparky-installer)
2. Or set the DOWNLOAD_REDIRECT_URL env var on this Worker
3. Or visit the GitHub releases page`,
      { status: 503, headers: { "Content-Type": "text/plain" } }
    );
  },
};
