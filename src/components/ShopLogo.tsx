import React from "react";
import { SHOP_BRANDING } from "@/config/shop";

export function ShopLogo({ size = 40 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={`${SHOP_BRANDING.name} logo`}
      className="shrink-0"
    >
      <circle cx="32" cy="32" r="30" fill="#D97706" />
      <circle cx="32" cy="32" r="25.5" fill="#FFFBEB" />
      <circle cx="32" cy="32" r="23" stroke="#D97706" strokeWidth="1.5" strokeDasharray="3 2" />
      {/* Chaat bowl silhouette */}
      <path d="M18 33C18 41.5 24.3 46.5 32 46.5C39.7 46.5 46 41.5 46 33H18Z" fill="#B45309" />
      <path d="M24 46.5H40L38 50H26L24 46.5Z" fill="#78350F" />
      {/* Garnish puris */}
      <circle cx="24.5" cy="29.5" r="3.5" fill="#F59E0B" />
      <circle cx="32" cy="28" r="4" fill="#EA580C" />
      <circle cx="39.5" cy="29.5" r="3.5" fill="#F59E0B" />
      {/* Monogram */}
      <text
        x="32"
        y="21"
        textAnchor="middle"
        fill="#78350F"
        fontSize="8.5"
        fontWeight="800"
        fontFamily="sans-serif"
        letterSpacing="0.8"
      >
        {SHOP_BRANDING.monogram}
      </text>
    </svg>
  );
}
