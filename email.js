// Sends the code through our Google Apps Script, which emails it from Gmail
export async function sendEmail(to, code) {
  const { MAIL_URL, MAIL_SECRET, RENDER } = process.env;
  if (!MAIL_URL || !MAIL_SECRET) {
    if (RENDER) throw new Error('Email is not set up on the server');
    console.log(`[local testing only] code for ${to}: ${code}`);
    return;
  }
  const res = await fetch(MAIL_URL, {
    method: 'POST',
    body: JSON.stringify({ secret: MAIL_SECRET, to, code }),
  });
  const answer = await res.text();
  if (answer !== 'ok') throw new Error(`Email failed: ${res.status} ${answer.slice(0, 100)}`);
}
