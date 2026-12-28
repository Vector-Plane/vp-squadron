import Site from "./site";

const api = "https://api.github.com/repos/Vector-Plane/vp-squadron/releases";
const releases = "https://github.com/Vector-Plane/vp-squadron/releases";

// Static export only. Never forward credentials or pass upstream bodies to the browser.
async function publicRelease() {
  const unavailable = {
    state: "unavailable",
    href: releases,
    tag: "",
  } as const;
  if (process.env.SQUADRON_REFRESH_RELEASE !== "1")
    return { ...unavailable, state: "unchecked" } as const;
  const options = {
    signal: AbortSignal.timeout(6000),
    redirect: "error",
    headers: { Accept: "application/vnd.github+json" },
  } as const;
  try {
    const result = await fetch(api + "/latest", options);
    if (result.status === 404) {
      // An unavailable repository also returns 404. Confirm public visibility.
      const list = await fetch(api + "?per_page=1", options);
      const data = list.ok && (await list.json());
      if (
        Array.isArray(data) &&
        (!data.length || (data.length === 1 && data[0]?.prerelease === true))
      )
        return { ...unavailable, state: "empty" } as const;
    }
    if (!result.ok) return unavailable;
    const { draft, prerelease, published_at, tag_name, html_url } =
      await result.json();
    if (
      draft !== false ||
      prerelease !== false ||
      !Number.isFinite(Date.parse(published_at)) ||
      typeof tag_name !== "string" ||
      !/^v?[0-9][a-zA-Z0-9.+_-]{0,79}$/.test(tag_name) ||
      html_url !== releases + "/tag/" + tag_name
    )
      return unavailable;
    return {
      state: "stable",
      tag: tag_name.replace(/^v/, ""),
      href: html_url,
    } as const;
  } catch {
    return unavailable;
  }
}

export default async function Page() {
  const release = await publicRelease();
  return <Site release={release} builtAt={new Date().toISOString()} />;
}
