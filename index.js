import express from 'express';
import { MongoClient, ObjectId } from 'mongodb';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import 'dotenv/config';

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(express.json({ limit: '2mb' }));
app.use(cors());

// Connect to MongoDB using environment credentials
const mongoUri =
  process.env.MONGODB_URI ||
  `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@${process.env.DB_HOST || 'cluster0.qaupbfi.mongodb.net'}`;
const client = new MongoClient(mongoUri);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log('You successfully connected to MongoDB!');
    return client;
  } catch (err) {
    console.dir(err);
    throw err;
  }
}

const connectedClient = await connectToMongoDB();
const db = connectedClient.db(process.env.MONGODB_DB || 'rentaldb');
const equipmentsCollection = db.collection('equipments');
const favoritesCollection = db.collection('favorites');
const bookingsCollection = db.collection('bookings');
const allUsersCollection = db.collection('user');
const paymentsCollection = db.collection('payments');

const JWT_SECRET = process.env.JWT_SECRET || '';

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const RENTAL_TYPES = ['Daily', 'Weekly', 'Monthly'];
const ROLES = ['customer', 'owner', 'admin'];
const EQUIPMENT_STATUSES = [
  'Pending',
  'Approved',
  'Available',
  'Rented',
  'Maintenance',
  'Rejected',
];
const PUBLIC_EQUIPMENT_STATUSES = ['Approved', 'Available', 'Rented', 'Maintenance'];
const RENTAL_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'READY_FOR_PICKUP',
  'DELIVERED',
  'ACTIVE',
  'RETURN_REQUESTED',
  'RETURNED',
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'OVERDUE',
  'DISPUTED',
];

// ---------------------------------------------------------------------------
// JWT + Role-based access control middlewares
// ---------------------------------------------------------------------------

export function verifyToken(req, res, next) {
  if (!JWT_SECRET) {
    return res.status(500).send({ message: 'Server authentication is not configured.' });
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  if (!token) {
    return res.status(401).send({ message: 'Authentication required.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded || typeof decoded !== 'object' || !decoded.sub) {
      throw new Error('Invalid token payload');
    }

    req.user = {
      id: String(decoded.sub),
      role: ROLES.includes(String(decoded.role)) ? String(decoded.role) : 'customer',
      email: typeof decoded.email === 'string' ? decoded.email : '',
      name: typeof decoded.name === 'string' ? decoded.name : '',
    };
    return next();
  } catch {
    return res.status(401).send({ message: 'Invalid or expired access token.' });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).send({ message: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).send({ message: 'You do not have permission to perform this action.' });
    }
    return next();
  };
}

export const verifyRenter = requireRole('customer');
export const verifyOwner = requireRole('owner');
export const verifyAdmin = requireRole('admin');

function verifyOwnerOrAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).send({ message: 'Authentication required.' });
  }
  if (!['owner', 'admin'].includes(req.user.role)) {
    return res.status(403).send({ message: 'Only equipment owners or admins can perform this action.' });
  }
  return next();
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function parseDateOnly(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return time;
}

function parseMonthOnly(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    return null;
  }

  return { year, month };
}

// Shared pricing rule used by the client booking calendar:
// - Daily: each calendar day (start and end inclusive) is one unit.
// - Weekly: calendar days / 7, rounded up.
// - Monthly: each month from start month to end month inclusive.
function getBookingUnits(rentalType, startDate, endDate) {
  if (rentalType === 'Monthly') {
    const start = parseMonthOnly(startDate);
    const end = parseMonthOnly(endDate);

    if (!start || !end) {
      return { error: 'Please select valid start and end months.' };
    }

    const months = (end.year - start.year) * 12 + (end.month - start.month) + 1;
    if (months < 1) {
      return { error: 'End month must be on or after the start month.' };
    }

    return { units: months };
  }

  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);

  if (start === null || end === null) {
    return { error: 'Please select valid start and end dates.' };
  }

  const days = Math.floor((end - start) / DAY_IN_MS) + 1;
  if (days < 1) {
    return { error: 'End date must be on or after the start date.' };
  }

  if (rentalType === 'Weekly') {
    return { units: Math.ceil(days / 7), days };
  }

  if (rentalType === 'Daily') {
    return { units: days, days };
  }

  return { error: 'Unsupported rental type.' };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toIsoDate(value) {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return String(value);
}

function monthKeyFromDate(dateValue) {
  const date = dateValue ? new Date(dateValue) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function lastMonthKeys(count = 6) {
  const keys = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

function monthLabel(key) {
  const [year, month] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, 1));
  return date.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
}

function isPaidStatus(value) {
  const status = String(value || '').toLowerCase();
  return ['paid', 'succeeded', 'complete', 'completed'].includes(status);
}

function roundCurrency(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Equipments
// ---------------------------------------------------------------------------

app.post('/addequipments', verifyToken, verifyOwner, async (req, res) => {
  try {
    const payload = req.body || {};
    const equipments = {
      ...payload,
      ownerId: req.user.id,
      status: 'Pending',
      createdAt: payload.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const result = await equipmentsCollection.insertOne(equipments);
    res.send(result);
  } catch (error) {
    console.error('Failed to add equipment:', error);
    res.status(500).send({ message: 'Failed to add equipment.' });
  }
});

app.get('/equipments', async (req, res) => {
  const query = {};
  try {
    if (req.query.ownerId) {
      query.ownerId = String(req.query.ownerId);
    }

    if (req.query.approved === 'true') {
      query.status = { $in: PUBLIC_EQUIPMENT_STATUSES };
    }

    if (req.query.status) {
      query.status = String(req.query.status);
    }

    if (req.query.availability) {
      const availability = String(req.query.availability);
      if (!['Available', 'Rented', 'Maintenance'].includes(availability)) {
        return res.status(400).send({ message: 'Invalid availability filter.' });
      }
      if (availability === 'Available') {
        query.status = { $in: ['Approved', 'Available'] };
        query.availableQuantity = { $gt: 0 };
      } else {
        query.status = availability;
      }
    }

    if (req.query.category) {
      query.category = String(req.query.category);
    }

    if (req.query.rentalType) {
      query.rentalType = String(req.query.rentalType);
    }

    if (req.query.search) {
      const search = escapeRegex(String(req.query.search).trim());
      if (search) {
        query.$or = [
          { name: { $regex: search, $options: 'i' } },
          { location: { $regex: search, $options: 'i' } },
          { category: { $regex: search, $options: 'i' } },
        ];
      }
    }

    const minPriceRaw = req.query.minPrice;
    const maxPriceRaw = req.query.maxPrice;
    const hasMinPrice = minPriceRaw !== undefined && String(minPriceRaw).trim() !== '';
    const hasMaxPrice = maxPriceRaw !== undefined && String(maxPriceRaw).trim() !== '';

    if (hasMinPrice || hasMaxPrice) {
      const minPrice = hasMinPrice ? Number(minPriceRaw) : undefined;
      const maxPrice = hasMaxPrice ? Number(maxPriceRaw) : undefined;

      if (
        (minPrice !== undefined && (!Number.isFinite(minPrice) || minPrice < 0)) ||
        (maxPrice !== undefined && (!Number.isFinite(maxPrice) || maxPrice < 0))
      ) {
        return res.status(400).send({ message: 'Invalid price range.' });
      }

      if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
        return res.status(400).send({
          message: 'Minimum price cannot be greater than maximum price.',
        });
      }

      query.rentalPrice = {};
      if (minPrice !== undefined) query.rentalPrice.$gte = minPrice;
      if (maxPrice !== undefined) query.rentalPrice.$lte = maxPrice;
    }

    const sortKey = String(req.query.sort || '').trim().toLowerCase();
    let sort;
    switch (sortKey) {
      case '':
      case 'recent':
      case 'newest':
        sort = { createdAt: -1, _id: -1 };
        break;
      case 'price-asc':
      case 'price-low-high':
        sort = { rentalPrice: 1, _id: -1 };
        break;
      case 'price-desc':
      case 'price-high-low':
        sort = { rentalPrice: -1, _id: -1 };
        break;
      default:
        return res.status(400).send({ message: 'Invalid sort option.' });
    }

    const total = await equipmentsCollection.countDocuments(query);

    // Optional pagination: only slices when limit/page are provided.
    const limitParam = Number(req.query.limit);
    const pageParam = Number(req.query.page);
    let cursor = equipmentsCollection.find(query).sort(sort);
    if (Number.isFinite(limitParam) && limitParam > 0) {
      const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;
      const safeLimit = Math.min(Math.floor(limitParam), 100);
      cursor = cursor.skip((Math.floor(page) - 1) * safeLimit).limit(safeLimit);
      res.setHeader('X-Total-Count', String(total));
      res.setHeader('X-Page', String(Math.floor(page)));
      res.setHeader('X-Limit', String(safeLimit));
    }

    const result = await cursor.toArray();
    res.send(result);
  } catch (error) {
    console.error('Failed to fetch equipments:', error);
    res.status(500).send({ message: 'Failed to fetch equipments.' });
  }
});

app.patch('/equipments', verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { equipmentId, nextStatus } = req.body || {};
    if (!ObjectId.isValid(String(equipmentId || ''))) {
      return res.status(400).send({ message: 'Invalid equipment id.' });
    }
    if (!EQUIPMENT_STATUSES.includes(String(nextStatus))) {
      return res.status(400).send({ message: 'Invalid equipment status.' });
    }

    const result = await equipmentsCollection.updateOne(
      { _id: new ObjectId(equipmentId) },
      { $set: { status: nextStatus, updatedAt: new Date().toISOString() } }
    );
    res.send(result);
  } catch (error) {
    console.error('Failed to update equipment status:', error);
    res.status(500).send({ message: 'Failed to update equipment status.' });
  }
});

app.get('/equipments/:id', async (req, res) => {
  const id = req.params.id;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }
  try {
    const equipment = await equipmentsCollection.findOne({
      _id: new ObjectId(id),
      status: { $in: PUBLIC_EQUIPMENT_STATUSES },
    });
    if (!equipment) {
      return res.status(404).send({ message: 'Equipment not found.' });
    }

    let owner = null;
    if (equipment.ownerId && ObjectId.isValid(String(equipment.ownerId))) {
      const ownerDoc = await allUsersCollection.findOne(
        { _id: new ObjectId(String(equipment.ownerId)) },
        {
          projection: {
            name: 1,
            email: 1,
            image: 1,
            phone: 1,
            phoneNumber: 1,
            companyName: 1,
            address: 1,
            createdAt: 1,
          },
        }
      );

      if (ownerDoc) {
        owner = {
          id: String(ownerDoc._id),
          name: ownerDoc.name || 'Verified Owner',
          email: ownerDoc.email || '',
          image: ownerDoc.image || '',
          phone: ownerDoc.phone || ownerDoc.phoneNumber || '',
          companyName: ownerDoc.companyName || '',
          address: ownerDoc.address || '',
          createdAt: toIsoDate(ownerDoc.createdAt),
        };
      }
    }

    res.send({ ...equipment, owner });
  } catch (error) {
    console.error('Failed to fetch equipment:', error);
    res.status(500).send({ message: 'Failed to fetch equipment.' });
  }
});

app.put('/equipments/:id', verifyToken, verifyOwnerOrAdmin, async (req, res) => {
  const id = req.params.id;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }

  try {
    const existing = await equipmentsCollection.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).send({ message: 'Equipment not found.' });
    }
    if (req.user.role !== 'admin' && String(existing.ownerId) !== req.user.id) {
      return res.status(403).send({ message: 'You can only update your own equipment.' });
    }

    const { _id, ownerId, status, ...updates } = req.body || {};
    const safeUpdates = {
      ...updates,
      ownerId: existing.ownerId,
      updatedAt: new Date().toISOString(),
    };

    // Owners cannot approve/reject their own listings.
    if (req.user.role === 'admin' && status !== undefined) {
      if (!EQUIPMENT_STATUSES.includes(String(status))) {
        return res.status(400).send({ message: 'Invalid equipment status.' });
      }
      safeUpdates.status = status;
    }

    const result = await equipmentsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: safeUpdates }
    );
    res.send(result);
  } catch (error) {
    console.error('Failed to update equipment:', error);
    res.status(500).send({ message: 'Failed to update equipment.' });
  }
});

app.delete('/equipments/:id', verifyToken, verifyOwnerOrAdmin, async (req, res) => {
  const id = req.params.id;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }

  try {
    const existing = await equipmentsCollection.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).send({ message: 'Equipment not found.' });
    }
    if (req.user.role !== 'admin' && String(existing.ownerId) !== req.user.id) {
      return res.status(403).send({ message: 'You can only delete your own equipment.' });
    }

    const result = await equipmentsCollection.deleteOne({ _id: new ObjectId(id) });
    res.send(result);
  } catch (error) {
    console.error('Failed to delete equipment:', error);
    res.status(500).send({ message: 'Failed to delete equipment.' });
  }
});

// ---------------------------------------------------------------------------
// Favorites (customer only, scoped to the JWT user)
// ---------------------------------------------------------------------------

app.get('/favorites/status', verifyToken, verifyRenter, async (req, res) => {
  const userId = req.user.id;
  const equipmentId = String(req.query.equipmentId || '').trim();

  if (!ObjectId.isValid(equipmentId)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }

  try {
    const favorite = await favoritesCollection.findOne({
      userId,
      equipmentId: new ObjectId(equipmentId),
    });
    res.send({ favorited: Boolean(favorite) });
  } catch (error) {
    console.error('Failed to check favorite:', error);
    res.status(500).send({ message: 'Failed to check favorite.' });
  }
});

app.get('/favorites', verifyToken, verifyRenter, async (req, res) => {
  const userId = req.user.id;
  try {
    const favorites = await favoritesCollection
      .aggregate([
        { $match: { userId } },
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $lookup: {
            from: 'equipments',
            localField: 'equipmentId',
            foreignField: '_id',
            as: 'equipment',
          },
        },
        { $unwind: { path: '$equipment', preserveNullAndEmptyArrays: true } },
      ])
      .toArray();

    res.send(
      favorites.map((favorite) => ({
        ...favorite,
        equipment: favorite.equipment
          ? {
              ...favorite.equipment,
              id: String(favorite.equipment._id),
            }
          : null,
      }))
    );
  } catch (error) {
    console.error('Failed to fetch favorites:', error);
    res.status(500).send({ message: 'Failed to fetch favorites.' });
  }
});

app.post('/favorites', verifyToken, verifyRenter, async (req, res) => {
  const userId = req.user.id;
  const equipmentId = String(req.body?.equipmentId || '').trim();

  if (!ObjectId.isValid(equipmentId)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }

  try {
    const equipmentObjectId = new ObjectId(equipmentId);
    const equipment = await equipmentsCollection.findOne({ _id: equipmentObjectId });
    if (!equipment) {
      return res.status(404).send({ message: 'Equipment not found.' });
    }

    await favoritesCollection.updateOne(
      { userId, equipmentId: equipmentObjectId },
      {
        $setOnInsert: {
          userId,
          equipmentId: equipmentObjectId,
          createdAt: new Date().toISOString(),
        },
      },
      { upsert: true }
    );

    res.status(201).send({ favorited: true });
  } catch (error) {
    console.error('Failed to add favorite:', error);
    res.status(500).send({ message: 'Failed to save favorite.' });
  }
});

app.delete('/favorites/:equipmentId', verifyToken, verifyRenter, async (req, res) => {
  const userId = req.user.id;
  const equipmentId = String(req.params.equipmentId || '').trim();

  if (!ObjectId.isValid(equipmentId)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }

  try {
    const result = await favoritesCollection.deleteOne({
      userId,
      equipmentId: new ObjectId(equipmentId),
    });
    res.send({ favorited: false, deletedCount: result.deletedCount });
  } catch (error) {
    console.error('Failed to remove favorite:', error);
    res.status(500).send({ message: 'Failed to remove favorite.' });
  }
});

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

// All bookings (admin monitoring)
app.get('/booking', verifyToken, verifyAdmin, async (req, res) => {
  try {
    const bookings = await bookingsCollection
      .aggregate([
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $lookup: {
            from: 'user',
            let: { customerId: '$customerId' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: [{ $toString: '$_id' }, '$$customerId'] },
                },
              },
              { $project: { name: 1, email: 1, image: 1 } },
            ],
            as: 'customer',
          },
        },
        {
          $lookup: {
            from: 'user',
            let: { ownerId: '$ownerId' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: [{ $toString: '$_id' }, '$$ownerId'] },
                },
              },
              { $project: { name: 1, email: 1, image: 1 } },
            ],
            as: 'owner',
          },
        },
        {
          $lookup: {
            from: 'equipments',
            let: { equipmentId: '$equipmentId' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: [{ $toString: '$_id' }, '$$equipmentId'] },
                },
              },
              { $project: { name: 1, category: 1, imageUrl: 1, location: 1 } },
            ],
            as: 'equipment',
          },
        },
        {
          $addFields: {
            customer: { $arrayElemAt: ['$customer', 0] },
            owner: { $arrayElemAt: ['$owner', 0] },
            equipment: { $arrayElemAt: ['$equipment', 0] },
          },
        },
      ])
      .toArray();

    res.send(
      bookings.map((booking) => ({
        ...booking,
        id: String(booking._id),
        equipmentId: String(booking.equipmentId ?? ''),
        equipmentName:
          booking.equipmentName || booking.equipment?.name || 'Untitled equipment',
        customerName: booking.customer?.name || '',
        customerEmail: booking.customer?.email || '',
        ownerName: booking.owner?.name || '',
        ownerEmail: booking.owner?.email || '',
        quantity: Number(booking.quantity ?? 1),
        paymentStatus: String(booking.paymentStatus || (booking.paidAt ? 'PAID' : 'PENDING')).toUpperCase(),
      }))
    );
  } catch (error) {
    console.error('Failed to fetch bookings:', error);
    res.status(500).send({ message: 'Failed to fetch bookings.' });
  }
});

// Customer's own bookings
app.get('/bookings/customer', verifyToken, verifyRenter, async (req, res) => {
  try {
    const bookings = await bookingsCollection
      .aggregate([
        { $match: { customerId: req.user.id } },
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $lookup: {
            from: 'equipments',
            let: { equipmentId: '$equipmentId' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: [{ $toString: '$_id' }, '$$equipmentId'] },
                },
              },
              {
                $project: {
                  name: 1,
                  category: 1,
                  imageUrl: 1,
                  location: 1,
                  rentalType: 1,
                  rentalPrice: 1,
                },
              },
            ],
            as: 'equipment',
          },
        },
        { $unwind: { path: '$equipment', preserveNullAndEmptyArrays: true } },
      ])
      .toArray();

    res.send(
      bookings.map((booking) => ({
        ...booking,
        id: String(booking._id),
        equipmentId: String(booking.equipmentId ?? ''),
        equipmentName:
          booking.equipmentName || booking.equipment?.name || 'Untitled equipment',
        equipment: booking.equipment
          ? { ...booking.equipment, id: String(booking.equipment._id) }
          : null,
        quantity: Number(booking.quantity ?? 1),
        paymentStatus: String(booking.paymentStatus || (booking.paidAt ? 'PAID' : 'PENDING')).toUpperCase(),
      }))
    );
  } catch (error) {
    console.error('Failed to fetch customer bookings:', error);
    res.status(500).send({ message: 'Failed to fetch your bookings.' });
  }
});

// Owner's equipment bookings
app.get('/bookings', verifyToken, verifyOwner, async (req, res) => {
  try {
    const bookings = await bookingsCollection
      .aggregate([
        { $match: { ownerId: req.user.id } },
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $lookup: {
            from: 'user',
            let: { customerId: '$customerId' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: [{ $toString: '$_id' }, '$$customerId'] },
                },
              },
              { $project: { name: 1, email: 1, image: 1 } },
            ],
            as: 'customer',
          },
        },
        {
          $lookup: {
            from: 'equipments',
            let: { equipmentId: '$equipmentId' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: [{ $toString: '$_id' }, '$$equipmentId'] },
                },
              },
              { $project: { name: 1, category: 1, imageUrl: 1, location: 1 } },
            ],
            as: 'equipment',
          },
        },
        {
          $addFields: {
            customer: { $arrayElemAt: ['$customer', 0] },
            equipment: { $arrayElemAt: ['$equipment', 0] },
          },
        },
      ])
      .toArray();

    res.send(
      bookings.map((booking) => ({
        ...booking,
        id: String(booking._id),
        equipmentId: String(booking.equipmentId ?? ''),
        equipmentName:
          booking.equipmentName || booking.equipment?.name || 'Untitled equipment',
        customerName: booking.customer?.name || '',
        customerEmail: booking.customer?.email || '',
        quantity: Number(booking.quantity ?? 1),
        paymentStatus: String(booking.paymentStatus || (booking.paidAt ? 'PAID' : 'PENDING')).toUpperCase(),
      }))
    );
  } catch (error) {
    console.error('Failed to fetch bookings:', error);
    res.status(500).send({ message: 'Failed to fetch bookings.' });
  }
});

app.post('/bookings', verifyToken, verifyRenter, async (req, res) => {
  const customerId = req.user.id;
  const equipmentId = String(req.body?.equipmentId || '').trim();
  const startDate = String(req.body?.startDate || '').trim();
  const endDate = String(req.body?.endDate || '').trim();
  const contactNumber = String(req.body?.contactNumber || '').trim();
  const deliveryAddress = String(req.body?.deliveryAddress || '').trim();
  const additionalNotes = String(req.body?.additionalNotes || req.body?.notes || '').trim();
  const quantityRaw = req.body?.quantity ?? 1;
  const quantity = Number(quantityRaw);

  if (!ObjectId.isValid(equipmentId)) {
    return res.status(400).send({ message: 'Invalid equipment id.' });
  }
  if (!Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).send({ message: 'Quantity must be at least 1.' });
  }
  if (!contactNumber || contactNumber.length < 5) {
    return res.status(400).send({ message: 'A valid contact number is required.' });
  }
  if (!deliveryAddress) {
    return res.status(400).send({ message: 'Delivery address is required.' });
  }

  try {
    const equipmentObjectId = new ObjectId(equipmentId);
    const equipment = await equipmentsCollection.findOne({ _id: equipmentObjectId });
    if (!equipment) {
      return res.status(404).send({ message: 'Equipment not found.' });
    }

    if (!RENTAL_TYPES.includes(equipment.rentalType)) {
      return res.status(400).send({ message: 'Unsupported rental type.' });
    }

    if (
      !['Approved', 'Available'].includes(equipment.status) ||
      Number(equipment.availableQuantity) <= 0
    ) {
      return res.status(409).send({
        message: 'This equipment is not currently available for booking.',
      });
    }

    if (Number(equipment.availableQuantity) < quantity) {
      return res.status(409).send({
        message: `Only ${equipment.availableQuantity} unit(s) are available for this equipment.`,
      });
    }

    const pricing = getBookingUnits(equipment.rentalType, startDate, endDate);
    if (pricing.error) {
      return res.status(400).send({ message: pricing.error });
    }

    const unitPrice = Number(equipment.rentalPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return res.status(400).send({ message: 'Invalid equipment rental price.' });
    }

    const totalPrice = roundCurrency(unitPrice * pricing.units * quantity);

    // Reserve stock for this pending booking.
    const stockUpdate = await equipmentsCollection.updateOne(
      {
        _id: equipmentObjectId,
        availableQuantity: { $gte: quantity },
        status: { $in: ['Approved', 'Available'] },
      },
      { $inc: { availableQuantity: -quantity } }
    );

    if (stockUpdate.modifiedCount !== 1) {
      return res.status(409).send({
        message: 'This equipment is no longer available in the requested quantity.',
      });
    }

    const booking = {
      equipmentId: equipmentObjectId,
      equipmentName: equipment.name,
      customerId,
      ownerId: equipment.ownerId,
      rentalType: equipment.rentalType,
      startDate,
      endDate,
      units: pricing.units,
      quantity,
      unitPrice,
      totalPrice,
      contactNumber,
      deliveryAddress,
      additionalNotes,
      status: 'PENDING',
      paymentStatus: 'PENDING',
      createdAt: new Date().toISOString(),
    };

    try {
      const result = await bookingsCollection.insertOne(booking);
      return res.status(201).send({
        ...result,
        booking: {
          ...booking,
          id: String(result.insertedId),
          equipmentId,
        },
      });
    } catch (insertError) {
      // Restore stock if the booking insert failed.
      await equipmentsCollection.updateOne(
        { _id: equipmentObjectId },
        { $inc: { availableQuantity: quantity } }
      );
      throw insertError;
    }
  } catch (error) {
    console.error('Failed to create booking:', error);
    res.status(500).send({ message: 'Failed to create booking.' });
  }
});

app.put('/bookings/:id/status', verifyToken, async (req, res) => {
  const id = String(req.params.id || '').trim();
  const status = String(req.body?.status || '').trim().toUpperCase();

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: 'Invalid booking id.' });
  }
  if (!RENTAL_STATUSES.includes(status)) {
    return res.status(400).send({ message: 'Invalid booking status.' });
  }

  try {
    const filter = { _id: new ObjectId(id) };
    if (req.user.role === 'owner') {
      filter.ownerId = req.user.id;
    } else if (req.user.role === 'customer') {
      // Customers may only cancel their own pending bookings.
      filter.customerId = req.user.id;
      filter.status = 'PENDING';
      if (status !== 'CANCELLED') {
        return res.status(403).send({ message: 'Customers can only cancel pending bookings.' });
      }
    } else if (req.user.role !== 'admin') {
      return res.status(403).send({ message: 'You do not have permission to update bookings.' });
    }

    const existing = await bookingsCollection.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).send({ message: 'Booking not found.' });
    }

    // Restore reserved stock when a booking is cancelled/rejected.
    const releasingStatuses = ['CANCELLED', 'REJECTED'];
    if (releasingStatuses.includes(status) && !releasingStatuses.includes(existing.status)) {
      const quantity = Number(existing.quantity ?? 1);
      if (existing.equipmentId && ObjectId.isValid(String(existing.equipmentId))) {
        await equipmentsCollection.updateOne(
          { _id: new ObjectId(String(existing.equipmentId)) },
          { $inc: { availableQuantity: quantity } }
        );
      }
    }

    const result = await bookingsCollection.updateOne(filter, {
      $set: {
        status,
        updatedAt: new Date().toISOString(),
      },
    });

    if (result.matchedCount === 0) {
      return res.status(404).send({ message: 'Booking not found or not permitted.' });
    }

    res.send({
      acknowledged: result.acknowledged,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      status,
    });
  } catch (error) {
    console.error('Failed to update booking status:', error);
    res.status(500).send({ message: 'Failed to update booking status.' });
  }
});

// ---------------------------------------------------------------------------
// Payments (read-only monitoring)
// ---------------------------------------------------------------------------

app.get('/payments', verifyToken, verifyAdmin, async (req, res) => {
  try {
    const payments = await paymentsCollection
      .find({})
      .sort({ paidAt: -1, _id: -1 })
      .toArray();
    res.send(payments.map((payment) => ({ ...payment, id: String(payment._id) })));
  } catch (error) {
    console.error('Failed to fetch payments:', error);
    res.status(500).send({ message: 'Failed to fetch payments.' });
  }
});

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

function buildMonthlyStats(referenceDocs, dateGetter, valueGetter, keys) {
  const buckets = new Map(keys.map((key) => [key, { month: key, label: monthLabel(key), count: 0, amount: 0 }]));
  for (const doc of referenceDocs) {
    const key = monthKeyFromDate(dateGetter(doc));
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.count += 1;
      bucket.amount += Number(valueGetter(doc) || 0);
    }
  }
  return keys.map((key) => {
    const bucket = buckets.get(key);
    return { ...bucket, amount: roundCurrency(bucket.amount) };
  });
}

app.get('/analytics/admin', verifyToken, verifyAdmin, async (_req, res) => {
  try {
    const [users, equipments, bookings, payments] = await Promise.all([
      allUsersCollection.find({}).toArray(),
      equipmentsCollection.find({}).toArray(),
      bookingsCollection.find({}).toArray(),
      paymentsCollection.find({}).toArray(),
    ]);

    const paidPayments = payments.filter((payment) => isPaidStatus(payment.status));
    const paidBookings = bookings.filter((booking) => isPaidStatus(booking.paymentStatus));
    const totalRevenue =
      paidPayments.length > 0
        ? paidPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
        : paidBookings.reduce((sum, booking) => sum + Number(booking.totalPrice || 0), 0);

    const keys = lastMonthKeys(6);
    const monthlyBookingStats = buildMonthlyStats(
      bookings,
      (booking) => booking.createdAt,
      (booking) => (isPaidStatus(booking.paymentStatus) ? booking.totalPrice : 0),
      keys
    );
    const monthlyPaymentStats = buildMonthlyStats(
      paidPayments.length > 0 ? paidPayments : paidBookings,
      (doc) => doc.paidAt || doc.createdAt,
      (doc) => doc.amount ?? doc.totalPrice,
      keys
    );

    const roleCounts = { customer: 0, owner: 0, admin: 0 };
    for (const user of users) {
      const role = ROLES.includes(user.role) ? user.role : 'customer';
      roleCounts[role] += 1;
    }

    const equipmentStatusCounts = {
      Pending: 0,
      Approved: 0,
      Rejected: 0,
      Other: 0,
    };
    for (const equipment of equipments) {
      if (equipment.status === 'Pending') equipmentStatusCounts.Pending += 1;
      else if (equipment.status === 'Rejected') equipmentStatusCounts.Rejected += 1;
      else if (['Approved', 'Available', 'Rented'].includes(equipment.status)) {
        equipmentStatusCounts.Approved += 1;
      } else equipmentStatusCounts.Other += 1;
    }

    const bookingStatusCounts = {};
    for (const booking of bookings) {
      const status = String(booking.status || 'PENDING').toUpperCase();
      bookingStatusCounts[status] = (bookingStatusCounts[status] || 0) + 1;
    }

    res.send({
      totals: {
        totalUsers: users.length,
        totalEquipment: equipments.length,
        totalBookings: bookings.length,
        pendingApprovals: equipments.filter((item) => item.status === 'Pending').length,
        completedRentals: bookings.filter(
          (booking) => String(booking.status).toUpperCase() === 'COMPLETED'
        ).length,
        totalRevenue: roundCurrency(totalRevenue),
        totalPayments: payments.length,
      },
      roleCounts,
      equipmentStatusCounts,
      bookingStatusCounts,
      monthlyBookings: monthlyBookingStats.map((row) => ({
        month: row.label,
        bookings: row.count,
        revenue: row.amount,
      })),
      monthlyRevenue: monthlyPaymentStats.map((row) => ({
        month: row.label,
        revenue: row.amount,
      })),
    });
  } catch (error) {
    console.error('Failed to build admin analytics:', error);
    res.status(500).send({ message: 'Failed to load admin analytics.' });
  }
});

app.get('/analytics/owner', verifyToken, verifyOwner, async (req, res) => {
  try {
    const ownerId = req.user.id;
    const [equipments, bookings, payments] = await Promise.all([
      equipmentsCollection.find({ ownerId }).toArray(),
      bookingsCollection.find({ ownerId }).toArray(),
      paymentsCollection.find({ ownerId }).toArray(),
    ]);

    const paidPayments = payments.filter((payment) => isPaidStatus(payment.status));
    const paidBookings = bookings.filter((booking) => isPaidStatus(booking.paymentStatus));
    const totalEarnings =
      paidPayments.length > 0
        ? paidPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
        : paidBookings.reduce((sum, booking) => sum + Number(booking.totalPrice || 0), 0);

    const keys = lastMonthKeys(6);
    const monthlyStats = buildMonthlyStats(
      paidPayments.length > 0 ? paidPayments : paidBookings,
      (doc) => doc.paidAt || doc.createdAt,
      (doc) => doc.amount ?? doc.totalPrice,
      keys
    );
    const monthlyBookingStats = buildMonthlyStats(
      bookings,
      (booking) => booking.createdAt,
      (booking) => (isPaidStatus(booking.paymentStatus) ? booking.totalPrice : 0),
      keys
    );

    const bookingStatusCounts = {};
    for (const booking of bookings) {
      const status = String(booking.status || 'PENDING').toUpperCase();
      bookingStatusCounts[status] = (bookingStatusCounts[status] || 0) + 1;
    }

    res.send({
      totals: {
        totalEquipment: equipments.length,
        approvedEquipment: equipments.filter((item) => item.status === 'Approved' || item.status === 'Available').length,
        pendingEquipment: equipments.filter((item) => item.status === 'Pending').length,
        totalBookings: bookings.length,
        completedRentals: bookings.filter(
          (booking) => String(booking.status).toUpperCase() === 'COMPLETED'
        ).length,
        activeBookings: bookings.filter((booking) =>
          ['PENDING', 'CONFIRMED', 'READY_FOR_PICKUP', 'DELIVERED', 'ACTIVE'].includes(
            String(booking.status).toUpperCase()
          )
        ).length,
        totalEarnings: roundCurrency(totalEarnings),
        totalPayments: payments.length,
      },
      bookingStatusCounts,
      monthlyEarnings: monthlyStats.map((row) => ({
        month: row.label,
        earnings: row.amount,
      })),
      monthlyBookings: monthlyBookingStats.map((row) => ({
        month: row.label,
        bookings: row.count,
      })),
    });
  } catch (error) {
    console.error('Failed to build owner analytics:', error);
    res.status(500).send({ message: 'Failed to load owner analytics.' });
  }
});

// ---------------------------------------------------------------------------
// Profile and Users (admin)
// ---------------------------------------------------------------------------

app.get('/dashboard/owner/profile', verifyToken, verifyOwner, async (req, res) => {
  try {
    let profile = null;
    if (ObjectId.isValid(req.user.id)) {
      profile = await allUsersCollection.findOne(
        { _id: new ObjectId(req.user.id) },
        {
          projection: {
            name: 1,
            email: 1,
            image: 1,
            phone: 1,
            phoneNumber: 1,
            address: 1,
            companyName: 1,
            companyEmail: 1,
            companyPhone: 1,
            companyWebsite: 1,
            companyAddress: 1,
            companyDescription: 1,
            role: 1,
            createdAt: 1,
          },
        }
      );
    }
    res.send(profile ? { ...profile, id: String(profile._id) } : req.user);
  } catch (error) {
    console.error('Failed to fetch owner profile:', error);
    res.status(500).send({ message: 'Failed to fetch profile.' });
  }
});

app.get('/users', verifyToken, verifyAdmin, async (_req, res) => {
  try {
    const result = await allUsersCollection
      .find({}, { projection: { password: 0 } })
      .toArray();
    res.send(result.map((user) => ({ ...user, id: String(user._id) })));
  } catch (error) {
    console.error('Failed to fetch users:', error);
    res.status(500).send({ message: 'Failed to fetch users.' });
  }
});

app.patch('/userstatus', verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { userId, nextStatus } = req.body || {};
    if (!ObjectId.isValid(String(userId || ''))) {
      return res.status(400).send({ message: 'Invalid user id.' });
    }
    if (!nextStatus) {
      return res.status(400).send({ message: 'Status is required.' });
    }
    const result = await allUsersCollection.updateOne(
      { _id: new ObjectId(userId) },
      { $set: { status: nextStatus, updatedAt: new Date().toISOString() } }
    );
    res.send(result);
  } catch (error) {
    console.error('Failed to update user status:', error);
    res.status(500).send({ message: 'Failed to update user status.' });
  }
});

app.patch('/updateroles', verifyToken, verifyAdmin, async (req, res) => {
  try {
    const { userId, nextRole } = req.body || {};
    if (!ObjectId.isValid(String(userId || ''))) {
      return res.status(400).send({ message: 'Invalid user id.' });
    }
    if (!ROLES.includes(String(nextRole))) {
      return res.status(400).send({ message: 'Invalid role.' });
    }
    const result = await allUsersCollection.updateOne(
      { _id: new ObjectId(userId) },
      { $set: { role: nextRole, updatedAt: new Date().toISOString() } }
    );
    res.send(result);
  } catch (error) {
    console.error('Failed to update user role:', error);
    res.status(500).send({ message: 'Failed to update user role.' });
  }
});

app.get('/', (req, res) => {
  res.send('Running Express ');
});

app.use((req, res) => {
  res.status(404).send({ message: `Route not found: ${req.method} ${req.path}` });
});

app.use((error, _req, res, _next) => {
  console.error('Unhandled server error:', error);
  res.status(500).send({ message: 'Internal server error.' });
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
