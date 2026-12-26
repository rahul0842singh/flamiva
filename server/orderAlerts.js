import {randomUUID} from 'node:crypto';

export function createOrderAlerts(repository, env = process.env, send = fetch) {
  const {
    TELEGRAM_BOT_TOKEN: token,
    TELEGRAM_CHAT_ID: chatId
  } = env;
  if (!token || !chatId) return null;

  const orders = repository.db.collection('orders');
  return async function processAlerts() {
    for (let count = 0; count < 10; count++) {
      const now = Date.now();
      const claim = randomUUID();
      const order = await orders.findOneAndUpdate({
        paymentStatus: 'paid', paymentMode: {$in: ['live', 'test']}, paymentReview: {$ne: true},
        adminDeleted: {$ne: true}, status: {$nin: ['cancelled', 'returned']},
        'telegramAlert.next': {$lte: now}, 'telegramAlert.attempts': {$lt: 5}
      }, {
        $set: {'telegramAlert.claim': claim, 'telegramAlert.next': now + 120000},
        $inc: {'telegramAlert.attempts': 1}
      }, {returnDocument: 'after'});
      if (!order) return;

      const body = JSON.stringify({chat_id: chatId, text: `${order.paymentMode === 'test' ? 'TEST order — no real payment' : 'New Flamiva order'}\nOrder ID: ${order.id}\nAmount: ₹${(order.paymentAmount / 100).toFixed(2)}\nPayment received.`});
      let accepted = false;
      try {
        const response = await send('https://api.telegram.org/bot' + token + '/sendMessage', {
          method: 'POST', body, signal: AbortSignal.timeout(12000),
          headers: {'Content-Type': 'application/json'}
        });
        accepted = response.ok && (await response.json()).ok === true;
      } catch {
        // The claim expires so a temporary network failure can be retried.
      }
      if (accepted) {
        await orders.updateOne({id: order.id, 'telegramAlert.claim': claim},
          {$set: {telegramAlert: {acceptedAt: new Date().toISOString()}}});
      } else {
        console.error('Telegram order alert failed', order.id, order.telegramAlert.attempts);
      }
    }
  };
}
