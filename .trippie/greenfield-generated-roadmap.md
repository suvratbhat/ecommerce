Month 1: Core Catalog & Product Experience

1.1 Product Catalog with Color & Size Selection
What: Displays all Road Roamios T-shirts with interactive color swatches and size pickers so users can explore options before adding to cart.
AI Approach: Scaffold Next.js App Router pages with shadcn/ui components, using Supabase client for product queries and React state for variant selection.
How it works:
  - Supabase `products` table stores SKUs with color hex values, size options, stock counts, and image URLs per variant
  - Color swatches render as clickable circles; selecting a color swaps the product image via Next.js `<Image>` with a smooth CSS transition
  - Size buttons (XS–3XL) disable out-of-stock options in real time using a Supabase realtime subscription
Files: New src/app/catalog/page.tsx, New src/app/catalog/[slug]/page.tsx, New src/components/ProductCard.tsx, New src/components/VariantPicker.tsx, New src/lib/supabase/products.ts
Cost: $0
Impact: HIGH - The catalog is the entire storefront; without it no purchase is possible and first impressions define conversion for Gen Z users.

1.2 Real-Time Virtual Try-On Preview
What: Lets users see a flat-lay or model mockup of the T-shirt rendered in their chosen color instantly, without leaving the product page.
AI Approach: Use CSS `mix-blend-mode` color overlay on a transparent PNG base image stored in Supabase Storage, toggled via React state; no external ML service needed.
How it works:
  - A base transparent-background T-shirt PNG is stored per design in Supabase Storage and served via Next.js Image optimization
  - A `<div>` overlay with `mix-blend-mode: multiply` and `background-color` set to the selected color hex simulates the tint in real time
  - A toggle button switches between flat-lay and a lifestyle model photo, both stored as separate variants in the product record
Files: New src/components/TryOnViewer.tsx, New src/components/ColorOverlay.tsx, update src/lib/supabase/products.ts
Cost: $0
Impact: HIGH - Visual confidence directly reduces return anxiety and drives impulse purchases among teenage and Gen Alpha shoppers.

1.3 Supabase Database Schema & Seed Data
What: Establishes the full relational schema for products, variants, orders, and cart items so all features have a stable data foundation.
AI Approach: Generate Supabase migration SQL files using the Supabase CLI, with Row Level Security policies and TypeScript types auto-generated via `supabase gen types`.
How it works:
  - Migration creates tables: `products`, `product_variants` (color, size, stock, price), `cart_items`, `orders`, `order_items`
  - RLS policies allow public read on products and variants; cart and order tables require authenticated or anonymous session tokens
  - Seed script populates 12 sample Road Roamios SKUs with realistic pricing, hex color codes, and image placeholder URLs
Files: New supabase/migrations/001_initial_schema.sql, New supabase/seed.sql, New src/types/database.ts
Cost: $0
Impact: MEDIUM - Infrastructure work with no user-visible output, but blocks every other feature if skipped.

1.4 Site Layout, Navigation & Brand Identity
What: Delivers the global header, footer, and mobile-first responsive layout that frames every page with the Road Roamios brand.
AI Approach: Use Next.js App Router `layout.tsx` with Tailwind CSS utility classes; mobile nav implemented as a headless Radix UI sheet drawer.
How it works:
  - `RootLayout` wraps all pages with a sticky header containing the Road Roamios logo, cart icon with item count badge, and hamburger menu on mobile
  - Tailwind config extended with brand color tokens (primary, accent) so all components stay visually consistent
  - Footer includes social links, a size guide anchor, and a COD policy blurb to build trust with first-time buyers
Files: New src/app/layout.tsx, New src/components/Header.tsx, New src/components/Footer.tsx, New src/components/MobileNav.tsx, New tailwind.config.ts
Cost: $0
Impact: MEDIUM - Polish and navigation affect bounce rate but the catalog and try-on are the primary retention drivers in Month 1.

---

Month 2: Cart, Checkout & Order Flow

2.1 Persistent Shopping Cart
What: Allows users to add T-shirt variants to a cart that persists across page refreshes and browser sessions without requiring login.
AI Approach: Store cart state in Supabase `cart_items` keyed to an anonymous UUID saved in a browser cookie via Next.js middleware; Zustand manages client-side optimistic updates.
How it works:
  - On first visit, Next.js middleware generates a `cart_id` UUID, sets it as an HttpOnly cookie, and upserts a session row in Supabase
  - `useCart` Zustand store hydrates from Supabase on mount, then mirrors every add/remove/quantity-change back to the database optimistically
  - Cart icon in the header shows a live count badge; a slide-out drawer lists items with thumbnail, variant label, quantity stepper, and line total
Files: New src/store/cartStore.ts, New src/components/CartDrawer.tsx, New src/components/CartItem.tsx, New src/middleware.ts, update src/lib/supabase/products.ts
Cost: $0
Impact: HIGH - A broken or ephemeral cart is the single biggest abandonment cause; persistence converts browsers into buyers.

2.2 Cash-on-Delivery Checkout Flow
What: Guides users through address entry and order confirmation with COD as the only payment method, completing the purchase in under 60 seconds.
AI Approach: Multi-step form built with React Hook Form and Zod validation; order creation handled by a Next.js Server Action that writes atomically to `orders` and `order_items` and decrements stock.
How it works:
  - Step 1: collect full name, phone, address, city, pin code — all validated client-side by Zod before submission
  - Step 2: order summary screen shows items, totals, estimated delivery window, and a prominent "COD — Pay on Delivery" badge
  - Server Action creates the order record, clears the cart session, and returns an order ID used to redirect to the confirmation page
Files: New src/app/checkout/page.tsx, New src/app/checkout/actions.ts, New src/components/CheckoutForm.tsx, New src/app/order-confirmation/[orderId]/page.tsx
Cost: $0
Impact: HIGH - COD is the primary trust mechanism for first-time teenage buyers who lack or distrust digital payment methods.

2.3 Order Confirmation & Email Receipt
What: Sends a branded order confirmation email immediately after purchase so customers have a written record of their COD order.
AI Approach: Trigger a Supabase Edge Function on `orders` insert that calls the Resend API with a React Email template rendered server-side.
How it works:
  - Supabase database webhook fires the Edge Function `send-order-confirmation` whenever a new row appears in `orders`
  - React Email template renders order ID, item list with images, delivery address, and "Pay ₹X on delivery" total in Road Roamios brand colors
  - Edge Function logs success/failure to a `email_logs` table for debugging without exposing keys to the client
Files: New supabase/functions/send-order-confirmation/index.ts, New src/emails/OrderConfirmation.tsx, New supabase/migrations/002_email_logs.sql
Cost: $0
Impact: MEDIUM - Confirmation emails reduce "did my order go through?" support queries and reinforce brand professionalism.

2.4 Stock Guard & Sold-Out UX
What: Prevents overselling by disabling add-to-cart for out-of-stock variants and showing real-time sold-out indicators on the catalog.
AI Approach: Supabase Realtime channel subscribes to `product_variants` stock changes; Server Action checkout uses a Postgres transaction with a `FOR UPDATE` row lock to prevent race conditions.
How it works:
  - `useVariantStock` hook subscribes to Supabase Realtime on the `product_variants` channel filtered by product ID
  - Size buttons re-render as disabled with a strikethrough label the moment stock hits zero, without a page reload
  - Checkout Server Action wraps the stock decrement and order insert in a single Postgres transaction; if stock is 0 it throws and returns a user-facing error before any row is written
Files: New src/hooks/useVariantStock.ts, update src/components/VariantPicker.tsx, update src/app/checkout/actions.ts
Cost: $0
Impact: MEDIUM - Prevents customer disappointment and operational disputes, but only becomes critical once traffic and inventory are meaningful.

---

Month 3: Discovery, Trust & Retention

3.1 Size Guide & Fit Recommender
What: Helps users pick the right size by entering their height and chest measurement and receiving an instant AI-matched recommendation.
AI Approach: Implement a pure TypeScript lookup function with measurement ranges per size stored in a JSON config; no ML model needed, deterministic mapping covers all cases.
How it works:
  - A modal triggered by "Find My Size" link renders two numeric inputs (height in cm, chest in cm) with Zod validation
  - A `recommendSize()` utility maps input ranges to XS–3XL using Road Roamios-specific size chart data stored in `src/config/sizeChart.ts`
  - Recommendation auto-selects the matching size button on the product page and shows a confidence note ("Best fit based on your measurements")
Files: New src/config/sizeChart.ts, New src/components/SizeGuideModal.tsx, New src/hooks/useSizeRecommender.ts, update src/components/VariantPicker.tsx
Cost: $0
Impact: HIGH - Size uncertainty is the top reason Gen Z shoppers abandon fashion purchases; a recommender directly lifts conversion.

3.2 Product Search & Filter
What: Lets users search by keyword and filter by color, size, and price range so they reach the right product in seconds.
AI Approach: Use Supabase full-text search (`to_tsvector`) on the `products` table with a GIN index; client-side filter state managed in URL search params via `nuqs` for shareable links.
How it works:
  - Search bar debounces input by 300ms then calls a Supabase RPC function that runs a full-text query against product name and description
  - Color, size, and price filters write to URL params via `nuqs`; the catalog page reads params server-side so filtered URLs are shareable and SEO-friendly
  - Active filters render as dismissible chips above the grid; "Clear all" resets URL params and re-fetches the full catalog
Files: New src/app/catalog/search.ts, New src/components/SearchBar.tsx, New src/components/FilterPanel.tsx, New supabase/migrations/003_search_index.sql
Cost: $0
Impact: HIGH - As the catalog grows beyond 10 designs, discoverability becomes the primary conversion bottleneck.

3.3 Order Tracking Page
What: Shows customers the live status of their COD order (Confirmed → Packed → Shipped → Out for Delivery → Delivered) on a branded timeline.
AI Approach: Supabase `order_status_history` table with timestamps; admin updates status via a simple protected route; customer views a public page keyed to order ID.
How it works:
  - Customer receives the order confirmation URL containing their order ID; the page fetches status history from Supabase and renders a vertical stepper timeline
  - Each status change is a new row in `order_status_history` with a timestamp and optional carrier note field
  - Page auto-refreshes every 60 seconds via `setInterval` and highlights the current active step with the brand accent color
Files: New src/app/track/[orderId]/page.tsx, New src/components/OrderTimeline.tsx, New supabase/migrations/004_order_tracking.sql, New src/app/admin/orders/page.tsx
Cost: $0
Impact: MEDIUM - Reduces "where is my order?" messages and builds post-purchase trust, but only matters after first orders ship.

3.4 Vitest Test Suite & CI Pipeline
What: Establishes automated unit and integration tests for cart logic, checkout actions, and size recommender so new features don't break existing flows.
AI Approach: Vitest with `@testing-library/react` for component tests; Supabase local dev stack via `supabase start` for integration tests; GitHub Actions workflow runs tests on every pull request.
How it works:
  - Unit tests cover `recommendSize()` edge cases, cart store reducers, and Zod checkout schema validation
  - Integration tests spin up the local Supabase instance and assert that the checkout Server Action correctly creates orders and decrements stock
  - GitHub Actions workflow installs dependencies, runs `supabase start`, executes `vitest run`, and blocks merge if any test fails
Files: New src/tests/sizeRecommender.test.ts, New src/tests/cartStore.test.ts, New src/tests/checkout.test.ts, New .github/workflows/ci.yml
Cost: $0
Impact: MEDIUM - Foundational for long-term velocity but invisible to end users; value compounds as the codebase grows.