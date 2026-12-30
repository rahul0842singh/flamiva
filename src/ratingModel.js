export function canRateOrder(order) {
  return order?.paymentStatus === 'paid' && order.paymentMode !== 'test'
    && !order.paymentReview && !['cancelled', 'returned'].includes(order.status);
}
