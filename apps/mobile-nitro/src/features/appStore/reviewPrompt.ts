import { createReviewPrompt } from "@t3tools/client-runtime/app-store";

// L7 distributes Android APKs via GitHub Releases rather than App Store or Google Play.
export const reviewPrompt = createReviewPrompt({
  load: () => undefined,
  save: () => undefined,
  requestReview: () => Promise.resolve(),
});
