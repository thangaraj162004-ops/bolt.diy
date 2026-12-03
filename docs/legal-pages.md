# Legal pages (Task 13A)

Public pages, needed for Razorpay live approval:
`/terms`, `/privacy`, `/refund-policy` and `/contact`. They are linked in the
start page footer (with `/terms-sites` and Report abuse), the phone account
sheet and the sign-in dialog. They are **drafts**: review them with a lawyer
before launch.

> **WARNING: replace the postal address before going live** (business name, email and date are filled in, Task 13B).
> All business details are in **one file**, `app/lib/legal/config.ts`:
> `YOUR_BUSINESS_NAME`, `YOUR_SUPPORT_EMAIL`, `YOUR_POSTAL_ADDRESS` and
> `YOUR_EFFECTIVE_DATE`. While any of them is left, `npm run check:legal`
> fails and the tests print a reminder.

## What the pages say (your rules)

- **Plans and prices:** taken from `app/lib/payments/packs.ts`, the same file
  the payment server uses: Pro $25 (350 credits), Ultra $60 (900 credits),
  Enterprise custom. No free plan; prices in USD; 1 credit per chat message.
- **Credit refunds:** a credit is refunded automatically when the AI fails
  before replying.
- **Refunds:** unused credits can be refunded within 7 days of purchase, on
  request by email. Used credits are not refundable. A refund takes "5 to 7
  working days" (`REFUND_PROCESSING_TIME` in the config; confirm it with
  Razorpay).
- **Cancellation:** a plan lasts 30 days and does not renew. When it ends,
  sites stay online for 14 more days and then go offline; projects stay saved.
- **Privacy:** Supabase (accounts and data), Cloudflare (hosting), Razorpay
  (payments; card details are never stored by us), Google Gemini and later
  other AI providers. Users can ask by email to delete their data. Cookies:
  only what is needed to sign in.

## How to fill in your details (on a phone)

1. On GitHub, open `app/lib/legal/config.ts` on the branch `esbuild-shim-1`
   and tap the pencil (Edit).
2. Replace the four `YOUR_...` values. Keep the quotes, for example
   `businessName: 'Example Software Pvt Ltd',`.
3. Tap **Commit changes**. Cloudflare rebuilds the app.
