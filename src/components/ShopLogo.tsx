import React from "react";
import { SHOP_BRANDING } from "@/config/shop";
import { SHOP_LOGO_DATA_URL } from "@/components/shop-logo-data";

export function ShopLogo({ size = 40 }: { size?: number }) {
  return (
    <img
      src={SHOP_LOGO_DATA_URL}
      width={size}
      height={size}
      alt={`${SHOP_BRANDING.name} logo`}
      className="shrink-0 object-contain"
      style={{ width: size, height: size }}
      decoding="async"
    />
  );
}
