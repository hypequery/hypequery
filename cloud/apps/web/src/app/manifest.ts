import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "hypequery",
    short_name: "hypequery",
    description: "Customer-facing analytics on ClickHouse.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#3a3f8c",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
