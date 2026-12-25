import {randomUUID} from 'node:crypto';

export function createOrderAlerts(repository, env = process.env, send = fetch) {
  const {
    TWILIO_ACCOUNT_SID: account,
    TWILIO_AUTH_TOKEN: token,
    TWILIO_WHATSAPP_FROM: sender,
    TWILIO_ORDER_CONTENT_SID: template
  } = env;
  if (!account || !token || !sender || !template) return null;

  const orders = repository.db.collection('orders');
  return async function processAlerts() {
    for (let count = 0; count < 10; count++) {
      const now = Date.now();
      const claim = randomUUID();
      const order = await orders.findOneAndUpdate({
        paymentStatus: 'paid', paymentMode: 'live', paymentReview: {$ne: true},
        adminDeleted: {$ne: true}, status: {$nin: ['cancelled', 'returned']},
        'whatsappAlert.next': {$lte: now}, 'whatsappAlert.attempts': {$lt: 5}
      }, {
        $set: {'whatsappAlert.claim': claim, 'whatsappAlert.next': now + 120000},
        $inc: {'whatsappAlert.attempts': 1}
      }, {returnDocument: 'after'});
      if (!order) return;

      const body = new URLSearchParams({
        From: 'whatsapp:' + sender.replace(/^whatsapp:/, ''),
        To: 'whatsapp:+918340251638',
        ContentSid: template,
        ContentVariables: JSON.stringify({
          1: String(order.id),
          2: (order.paymentAmount / 100).toFixed(2)
        })
      });
      let accepted = false;
      try {
        const response = await send('https://api.twilio.com/2010-04-01/Accounts/' + account + '/Messages.json', {
          method: 'POST', body, signal: AbortSignal.timeout(12000),
          headers: {Authorization: 'Basic ' + Buffer.from(account + ':' + token).toString('base64')}
        });
        accepted = response.ok;
      } catch {
        // The claim expires so a temporary network failure can be retried.
      }
      if (accepted) {
        await orders.updateOne({id: order.id, 'whatsappAlert.claim': claim},
          {$set: {whatsappAlert: {acceptedAt: new Date().toISOString()}}});
      } else {
        console.error('Twilio order alert failed', order.id, order.whatsappAlert.attempts);
      }
    }
  };
}
