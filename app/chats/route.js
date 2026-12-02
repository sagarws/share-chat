// /chats → the shared Google Doc. A route handler (not a page) so the
// response carries a real Location header instead of a prerendered meta refresh.
const DOC_URL =
  'https://docs.google.com/document/d/1lnMek1UFBjg-YCwtPAwHS4Af4KyXoporgvPnvKKGC2M/edit?tab=t.0';

export const dynamic = 'force-dynamic';

export function GET() {
  return Response.redirect(DOC_URL, 307);
}
