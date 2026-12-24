import React from "react";
import { SHOP_BRANDING } from "@/config/shop";

export function ShopLogo({ size = 40 }: { size?: number }) {
  return (
    <img
      src="/images/shop-logo.webp"
      width={size}
      height={size}
      alt={`${SHOP_BRANDING.name} logo`}
      className="shrink-0 object-contain"
      style={{ width: size, height: size }}
      decoding="async"
    />
  );
}
