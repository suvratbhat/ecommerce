Month 1: Core Catalog & Product Experience

1.1 Supabase Database Schema & Seed
What: Establish the core data structure for T-shirt products, variants (color/size), and inventory management.
AI Approach: Generate SQL migrations using Supabase syntax and TypeScript types using the Supabase CLI to ensure type safety across the application.
How it works:
  - Define `products` table with name, description, and base price.
  - Create `variants` table linked to products with color hex codes, size labels, and stock counts.
  - Implement Row Level Security (RLS) policies for public read access to catalog data.
Files: New supabase/migrations/20231027_initial_schema.sql, new src/types/database.types.ts
Cost: $0
Impact: HIGH - Essential foundation for all product displays and inventory tracking.

1.2 Dynamic Product Catalog with Advanced Filtering
What: A high-performance browsing page allowing users to filter "Road Roamios" gear by category and color.
AI Approach: Use Next.js Server Components for SEO-friendly fetching and the `lucide-react` library for a modern GenZ UI aesthetic.
How it works:
  - Fetch products from Supabase using the `supabase-js` client within a Server Component.
  - Implement a sidebar filter for size (S, M, L, XL) and color swatches.
  - Use URL search params to maintain filter state for easy link sharing.
Files: New src/app/products/page.tsx, new src/components/ProductCard.tsx, update src/lib/supabase.ts
Cost: $0
Impact: HIGH - Primary entry point for users to discover and select merchandise.

1.3 Real-time Color & Size Swatcher
What: Interactive UI on product pages that dynamically updates the preview image based on user selection.
AI Approach: Implement React state management with Framer Motion to animate transitions between color variants smoothly.
How it works:
  - Create a custom hook `useProductSelection` to track active color/size combinations.
  - Map specific color variants to unique image URLs stored in Supabase Storage.
  - Disable size options that are out of stock for specific color selections in real-time.
Files: New src/components/ProductViewer.tsx, new src/hooks/useProductSelection.ts
Cost: $0
Impact: MEDIUM - Provides the "real-time look" requested for teenage/GenZ users.

1.4 Persistent Shopping Cart System
What: A client-side cart that saves selections across sessions using local storage and state management.
AI Approach: Implement a lightweight global state using `Zustand` with the `persist` middleware for local storage synchronization.
How it works:
  - Store product ID, variant ID, quantity, and price in the cart state.
  - Create a slide-out cart drawer for quick summary views without leaving the product page.
  - Validate stock availability against the Supabase database before allowing items into the cart.
Files: New src/store/useCartStore.ts, new src/components/CartDrawer.tsx, update src/app/layout.tsx
Cost: $0
Impact: MEDIUM - Crucial step for converting interest into a pending purchase.

Month 2: Conversion & Fulfillment

2.1 Quick COD Checkout Flow
What: A streamlined, single-page checkout specifically designed for Cash on Delivery (COD).
AI Approach: Use `react-hook-form` and `Zod` for high-speed client-side validation of shipping addresses.
How it works:
  - Collect user contact info, delivery address, and phone number for COD confirmation.
  - Implement a "Quick Buy" button that skips the cart for immediate purchase of a single item.
  - Save the order to a `orders` table in Supabase with a default status of "Pending Confirmation."
Files: New src/app/checkout/page.tsx, new src/components/OrderForm.tsx, update src/store/useCartStore.ts
Cost: $0
Impact: HIGH - Direct fulfillment of the core goal to provide quick COD purchases.

2.2 Order Tracking & Status Dashboard
What: A simple lookup page for users to check their Road Roamios order progress via order ID or phone number.
AI Approach: Use Supabase Realtime subscriptions to update the UI instantly if an admin changes the order status.
How it works:
  - Create a public-facing order status route that fetches data based on a hashed order ID.
  - Display a progress timeline (Ordered -> Processing -> Shipped -> Delivered).
  - Use a simple "Verify via SMS code" logic (simulated) to protect order privacy.
Files: New src/app/orders/[id]/page.tsx, new src/lib/orderActions.ts
Cost: $0
Impact: HIGH - Reduces customer support inquiries and builds trust with GenZ shoppers.

2.3 Virtual "Lookbook" Preview Overlay
What: A creative visualizer that lets users overlay T-shirt designs onto different "vibe" backgrounds or model silhouettes.
AI Approach: Use CSS mix-blend-mode and Next.js Image masks to simulate how fabrics look in different lighting.
How it works:
  - Pre-render T-shirt PNGs with transparency and use CSS filters to apply chosen hex colors.
  - Allow users to toggle between "Street Style" and "Studio" background settings.
  - Implement a "Share Look" button that captures the current preview as a social-ready image.
Files: New src/components/VirtualPreview.tsx, new src/utils/imageEffects.ts
Cost: $0
Impact: MEDIUM - Engaging feature specifically targeting the target demographic's visual needs.

2.4 Performance Optimization & Automated Testing
What: Ensuring the site is ultra-fast on mobile devices and free of checkout bugs via Vitest.
AI Approach: Write unit tests for the cart logic and use Vitest for component testing to ensure checkout never breaks.
How it works:
  - Configure `next/image` for automatic WebP conversion and responsive sizing.
  - Write test suites for `useCartStore` to verify price calculations and tax logic.
  - Perform lighthouse audit optimizations to ensure <1s Page Load for mobile GenZ users.
Files: New src/__tests__/cart.test.ts, update next.config.js, new vitest.config.ts
Cost: $0
Impact: MEDIUM - Essential for maintaining high conversion rates on mobile devices.