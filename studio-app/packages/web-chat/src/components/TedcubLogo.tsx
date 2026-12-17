import React from "react";

/**
 * Tedcub official 24x24 8-bit pixel-art mascot logo:
 * Cool caramel teddy bear wearing pixel sunglasses + chunky gold chain,
 * raising a sparkling champagne coupe (Leo DiCaprio toast vibe).
 * Matches @dicebear/pixel-art crispEdges style across the app.
 */
export function TedcubLogo({
  className = "h-8 w-8 rounded-lg",
  title = "Tedcub Robot",
}: {
  className?: string;
  title?: string;
}) {
  return (
    <img
      src="/tedcub-logo.svg"
      alt={title}
      title={title}
      draggable={false}
      className={`shrink-0 select-none object-cover ${className}`}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
