import {ObjectId} from 'mongodb';
import {fail} from './domain.js';
import {canRateOrder} from '../src/ratingModel.js';

function validScore(score) {
  if (!Number.isInteger(score) || score < 1 || score > 5) fail('Choose a rating from 1 to 5 stars.');
  return score;
}

export function registerRatings(app, repository, session, admin) {
  const db = repository.db;
  if (!db) return;
  const ratings = db.collection('productRatings');
  const orders = db.collection('orders');

  async function eligibleOrder(req) {
    const order = await orders.findOne({id: req.params.id, userId: req.identity.userId});
    if (!canRateOrder(order)) fail('Ratings are available for eligible paid orders.', 403);
    return order;
  }

  async function summaries(match = {}) {
    return ratings.aggregate([
      {$match: match},
      {$group: {_id: '$productId', count: {$sum: 1}, average: {$avg: {$ifNull: ['$adminScore', '$score']}}}},
      {$project: {_id: 0, productId: '$_id', count: 1, average: {$round: ['$average', 1]}}},
    ]).toArray();
  }

  app.get('/api/products/:id/rating', async (req, res) => {
    const result = await summaries({productId: req.params.id});
    res.json(result[0] ?? {average: null, count: 0});
  });

  app.get('/api/orders/:id/ratings', session, async (req, res) => {
    const order = await eligibleOrder(req);
    const rows = await ratings.find({
      userId: req.identity.userId, productId: {$in: order.items.map(item => item.id)},
    }, {projection: {_id: 0, productId: 1, score: 1}}).toArray();
    res.json(rows);
  });

  app.put('/api/orders/:id/ratings/:productId', session, async (req, res) => {
    const order = await eligibleOrder(req);
    const productId = req.params.productId;
    if (!order.items.some(item => item.id === productId)) fail('This product is not in your order.', 403);
    const score = validScore(req.body?.score);
    const filter = {productId, userId: req.identity.userId};
    try {
      await ratings.updateOne(filter, {$setOnInsert: {
        ...filter, score, orderId: order.id, createdAt: new Date(),
      }}, {upsert: true});
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    const saved = await ratings.findOne(filter);
    res.json({productId, score: saved.score});
  });

  app.get('/api/admin/ratings', session, admin, async (_req, res) => res.json(await summaries()));
  app.get('/api/admin/ratings/:productId', session, admin, async (req, res) => {
    const rows = await ratings.find({productId: req.params.productId}, {
      projection: {orderId: 1, score: 1, adminScore: 1, createdAt: 1},
    }).sort({createdAt: -1}).toArray();
    res.json(rows);
  });
  app.patch('/api/admin/ratings/:productId/:ratingId', session, admin, async (req, res) => {
    if (!ObjectId.isValid(req.params.ratingId)) fail('Rating not found.', 404);
    const score = req.body?.score;
    const update = score === null
      ? {$unset: {adminScore: '', editedAt: '', editedBy: ''}}
      : {$set: {adminScore: validScore(score), editedAt: new Date(), editedBy: req.identity.userId}};
    const result = await ratings.updateOne({
      _id: new ObjectId(req.params.ratingId), productId: req.params.productId,
    }, update);
    if (!result.matchedCount) fail('Rating not found.', 404);
    res.json({saved: true});
  });
}
