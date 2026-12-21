import express from 'express';
import { MongoClient, ObjectId } from 'mongodb';
import cors from 'cors';
import 'dotenv/config'

const app = express();
const port = process.env.PORT || 5000;

//Middleware
app.use(express.json())
app.use(cors())



// connect to MongoDB
const client = new MongoClient(`mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@cluster0.qaupbfi.mongodb.net`);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const connectedClient= await connectToMongoDB();
const db = connectedClient.db("rentaldb");
const equipmentsCollection = db.collection("equipments");
const favoritesCollection = db.collection("favorites");
const bookingsCollection = db.collection("bookings");
const allUsersCollection =db.collection("user")
const sessionCollection = db.collection("session")



const verifyToken = async(req,res,next)=>{
  const authHeader = req.headers.authorization
  if(!authHeader){
    res.send({
      status:401,
      message:"unauthorized"
    })
    return;
  }
  const token = authHeader.split(" ")[1];
  if(!token){
    res.send({
      status:401,
      message:"You have No Token"
    })
    return;
  }
  const query = {token};
  const session = await sessionCollection.findOne(query);
  if(!session){
    res.send({
      status:401,
      message:"Token Not Found"
    })
    return;
  }
 
  const myuserId = await session.userId;
  // console.log("myuserId",myuserId)
  const userQuery ={_id:new ObjectId(myuserId)}

  // console.log(userQuery)
  const user = await allUsersCollection.findOne(userQuery);
  // console.log(user)
  if(!user){
   res.send({
      status:401,
      message:"users Not Found"
    })
    return;
  }

  req.user = user

  next();
}




const DAY_IN_MS = 24 * 60 * 60 * 1000;
const RENTAL_TYPES = ["Daily", "Weekly", "Monthly"];
const RENTAL_STATUSES = [
    "PENDING",
    "CONFIRMED",
    "READY_FOR_PICKUP",
    "DELIVERED",
    "ACTIVE",
    "RETURN_REQUESTED",
    "RETURNED",
    "COMPLETED",
    "CANCELLED",
    "REJECTED",
    "OVERDUE",
    "DISPUTED",
];

function parseDateOnly(value) {
    if(typeof value !== "string"){
        return null;
    }

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if(!match){
        return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const time = Date.UTC(year, month - 1, day);
    const date = new Date(time);

    if(
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    ){
        return null;
    }

    return time;
}

function parseMonthOnly(value) {
    if(typeof value !== "string"){
        return null;
    }

    const match = /^(\d{4})-(\d{2})$/.exec(value);
    if(!match){
        return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    if(month < 1 || month > 12){
        return null;
    }

    return { year, month };
}

// Shared pricing rule used by the client booking calendar:
// - Daily: each calendar day (start and end inclusive) is one unit.
// - Weekly: calendar days / 7, rounded up (e.g. 8 days = 1.14 -> 2 weeks).
// - Monthly: each month from start month to end month inclusive.
function getBookingUnits(rentalType, startDate, endDate) {
    if(rentalType === "Monthly"){
        const start = parseMonthOnly(startDate);
        const end = parseMonthOnly(endDate);

        if(!start || !end){
            return { error: "Please select valid start and end months." };
        }

        const months =
            (end.year - start.year) * 12 + (end.month - start.month) + 1;

        if(months < 1){
            return { error: "End month must be on or after the start month." };
        }

        return { units: months };
    }

    const start = parseDateOnly(startDate);
    const end = parseDateOnly(endDate);

    if(start === null || end === null){
        return { error: "Please select valid start and end dates." };
    }

    const days = Math.floor((end - start) / DAY_IN_MS) + 1;

    if(days < 1){
        return { error: "End date must be on or after the start date." };
    }

    if(rentalType === "Weekly"){
        return { units: Math.ceil(days / 7), days };
    }

    if(rentalType === "Daily"){
        return { units: days, days };
    }

    return { error: "Unsupported rental type." };
}


// Call this only when your application terminates
// export async function disconnectFromMongoDB() {
//   await client.close();
// }

app.post("/addequipments",verifyToken,async(req,res)=>{
    const equipments = {
        ...req.body,
        createdAt: req.body?.createdAt || new Date().toISOString(),
    };
    console.log(equipments)
    const result = await equipmentsCollection.insertOne(equipments);
    console.log(result)
    res.send(result)
})
const PUBLIC_EQUIPMENT_STATUSES = [
    "Approved",
    "Available",
    "Rented",
    "Maintenance",
];

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

app.get("/equipments",async(req,res)=>{
    const query={}
    if(req.query.ownerId){
        query.ownerId = {
      $regex: `^${req.query.ownerId}$`,
      $options: "i"
    };
    }

    // Public catalog only exposes listings that have been approved.
    if(req.query.approved === "true"){
        query.status = { $in: PUBLIC_EQUIPMENT_STATUSES };
    }

    if(req.query.status){
        query.status = String(req.query.status);
    }

    if(req.query.availability){
        const availability = String(req.query.availability);
        if(!["Available", "Rented", "Maintenance"].includes(availability)){
            return res.status(400).send({message:"Invalid availability filter."});
        }
        if(availability === "Available"){
            query.status = { $in: ["Approved", "Available"] };
            query.availableQuantity = { $gt: 0 };
        }else{
            query.status = availability;
        }
    }

    if(req.query.category){
        query.category = String(req.query.category);
    }

    if(req.query.rentalType){
        query.rentalType = String(req.query.rentalType);
    }

    if(req.query.search){
        const search = escapeRegex(String(req.query.search).trim());
        if(search){
            query.$or = [
                { name: { $regex: search, $options: "i" } },
                { location: { $regex: search, $options: "i" } },
            ];
        }
    }

    // Price range filter
    const minPriceRaw = req.query.minPrice;
    const maxPriceRaw = req.query.maxPrice;
    const hasMinPrice =
        minPriceRaw !== undefined && String(minPriceRaw).trim() !== "";
    const hasMaxPrice =
        maxPriceRaw !== undefined && String(maxPriceRaw).trim() !== "";

    if(hasMinPrice || hasMaxPrice){
        const minPrice = hasMinPrice ? Number(minPriceRaw) : undefined;
        const maxPrice = hasMaxPrice ? Number(maxPriceRaw) : undefined;

        if(
            (minPrice !== undefined && (!Number.isFinite(minPrice) || minPrice < 0)) ||
            (maxPrice !== undefined && (!Number.isFinite(maxPrice) || maxPrice < 0))
        ){
            return res.status(400).send({ message: "Invalid price range." });
        }

        if(
            minPrice !== undefined &&
            maxPrice !== undefined &&
            minPrice > maxPrice
        ){
            return res.status(400).send({
                message: "Minimum price cannot be greater than maximum price.",
            });
        }

        query.rentalPrice = {};
        if(minPrice !== undefined) query.rentalPrice.$gte = minPrice;
        if(maxPrice !== undefined) query.rentalPrice.$lte = maxPrice;
    }

    // Sorting
    const sortKey = String(req.query.sort || "").trim().toLowerCase();
    let sort;
    switch(sortKey){
        case "":
        case "recent":
        case "newest":
            sort = { createdAt: -1, _id: -1 };
            break;
        case "price-asc":
        case "price-low-high":
            sort = { rentalPrice: 1, _id: -1 };
            break;
        case "price-desc":
        case "price-high-low":
            sort = { rentalPrice: -1, _id: -1 };
            break;
        default:
            return res.status(400).send({ message: "Invalid sort option." });
    }

    try{
        const result = await equipmentsCollection.find(query).sort(sort).toArray();
        res.send(result);
    }catch(error){
        console.error("Failed to fetch equipments:", error);
        res.status(500).send({ message: "Failed to fetch equipments." });
    }
})
app.get("/equipments/:id",async(req,res)=>{
  const id = req.params.id;
  if(!ObjectId.isValid(id)){
    return res.status(400).send({message:"Invalid equipment id."})
  }
  try{
    const equipment = await equipmentsCollection.findOne({
      _id: new ObjectId(id),
      status: { $in: PUBLIC_EQUIPMENT_STATUSES },
    });
    if(!equipment){
      return res.status(404).send({message:"Equipment not found."})
    }
    res.send(equipment)
  }catch(error){
    console.error("Failed to fetch equipment:",error)
    res.status(500).send({message:"Failed to fetch equipment."})
  }
})

// update the equipement from edit option 
app.put("/equipments/:id",verifyToken,async(req,res)=>{
  const id = req.params.id;
  if(!ObjectId.isValid(id)){
    return res.status(400).send({message:"Invalid equipment id."})
  }
  const {_id, ...updates} = req.body;
  try{
    const result = await equipmentsCollection.updateOne(
      {_id:new ObjectId(id)},
      {$set:updates}
    )
    res.send(result)
  }catch(error){
    console.error("Failed to update equipment:",error)
    res.status(500).send({message:"Failed to update equipment."})
  }
})
app.delete("/equipments/:id",verifyToken,async(req,res)=>{
  const id = req.params.id;
  console.log(id)
  const result = await equipmentsCollection.deleteOne({_id:new ObjectId(id)})
  res.send(result)
})

// Favorites : Checking the Favorite status in single page 
app.get("/favorites/status",verifyToken,async(req,res)=>{
  const userId = String(req.query.userId || "").trim();
  const equipmentId = String(req.query.equipmentId || "").trim();
  // console.log({userId,equipmentId})
  if(!userId){
    return res.status(400).send({message:"userId is required."});
  }
  if(!ObjectId.isValid(equipmentId)){
    return res.status(400).send({message:"Invalid equipment id."});
  }

  try{
    const favorite = await favoritesCollection.findOne({
      userId,
      equipmentId: new ObjectId(equipmentId),
    });
    res.send({ favorited: Boolean(favorite) });
  }catch(error){
    console.error("Failed to check favorite:", error);
    res.status(500).send({message:"Failed to check favorite."});
  }
})


// Get all the information of Favorite by userId and then findout the information of equipment 

app.get("/favorites",verifyToken,async(req,res)=>{
  const userId = String(req.query.userId || "").trim();

  if(!userId){
    return res.status(400).send({message:"userId is requireds."});
  }

  try{
    const favorites = await favoritesCollection.aggregate([
      { $match: { userId } },
      { $sort: { createdAt: -1, _id: -1 } },
      {
        $lookup: {
          from: "equipments",   // collection name
          localField: "equipmentId",
          foreignField: "_id",
          as: "equipment",
        },
      },
      { $unwind: { path: "$equipment", preserveNullAndEmptyArrays: true } },
    ]).toArray();

    res.send(
      favorites.map((favorite)=>({
        ...favorite,
        equipment: favorite.equipment
          ? {
              ...favorite.equipment,
              id: String(favorite.equipment._id),
            }
          : null,
      }))
    );
  }catch(error){
    console.error("Failed to fetch favorites:", error);
    res.status(500).send({message:"Failed to fetch favorites."});
  }
})



// adding the Favorite equipment
app.post("/favorites",verifyToken,async(req,res)=>{
  const userId = String(req.body?.userId || "").trim();
  const equipmentId = String(req.body?.equipmentId || "").trim();

  if(!userId){
    return res.status(400).send({message:"userId is required."});
  }
  if(!ObjectId.isValid(equipmentId)){
    return res.status(400).send({message:"Invalid equipment id."});
  }

  try{
    const equipmentObjectId = new ObjectId(equipmentId);
    console.log(equipmentObjectId)
    const equipment = await equipmentsCollection.findOne({
      _id: equipmentObjectId,
    });

    if(!equipment){
      return res.status(404).send({message:"Equipment not found."});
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
  }catch(error){
    console.error("Failed to add favorite:", error);
    res.status(500).send({message:"Failed to save favorite."});
  }
})

app.delete("/favorites/:equipmentId",verifyToken,async(req,res)=>{
  const userId = String(req.query.userId || "").trim();
  const equipmentId = String(req.params.equipmentId || "").trim();

  if(!userId){
    return res.status(400).send({message:"userId is required."});
  }
  if(!ObjectId.isValid(equipmentId)){
    return res.status(400).send({message:"Invalid equipment id."});
  }

  try{
    const result = await favoritesCollection.deleteOne({
      userId,
      equipmentId: new ObjectId(equipmentId),
    });
    res.send({ favorited: false, deletedCount: result.deletedCount });
  }catch(error){
    console.error("Failed to remove favorite:", error);
    res.status(500).send({message:"Failed to remove favorite."});
  }
})

// Bookings
app.get("/bookings",verifyToken,async(req,res)=>{
  // ownerId is optional: admins omit it to fetch every rental on the platform.
  const ownerId = String(req.query.ownerId || "").trim();

  try{
    const bookings = await bookingsCollection
      .find(ownerId ? { ownerId } : {})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    res.send(
      bookings.map((booking)=>({
        ...booking,
        id: String(booking._id),
        equipmentId: String(booking.equipmentId),
      }))
    );
  }catch(error){
    console.error("Failed to fetch bookings:", error);
    res.status(500).send({message:"Failed to fetch bookings."});
  }
})

app.post("/bookings",verifyToken,async(req,res)=>{
  const customerId = String(req.body?.customerId || "").trim();
  const equipmentId = String(req.body?.equipmentId || "").trim();
  const startDate = String(req.body?.startDate || "").trim();
  const endDate = String(req.body?.endDate || "").trim();

  if(!customerId){
    return res.status(400).send({message:"customerId is required."});
  }
  if(!ObjectId.isValid(equipmentId)){
    return res.status(400).send({message:"Invalid equipment id."});
  }

  try{
    const equipmentObjectId = new ObjectId(equipmentId);
    const equipment = await equipmentsCollection.findOne({
      _id: equipmentObjectId,
    });

    if(!equipment){
      return res.status(404).send({message:"Equipment not found."});
    }

    if(!RENTAL_TYPES.includes(equipment.rentalType)){
      return res.status(400).send({message:"Unsupported rental type."});
    }

    if(
      equipment.status === "Rented" ||
      equipment.status === "Maintenance" ||
      Number(equipment.availableQuantity) <= 0
    ){
      return res.status(409).send({
        message: "This equipment is not currently available for booking.",
      });
    }

    const pricing = getBookingUnits(
      equipment.rentalType,
      startDate,
      endDate
    );

    if(pricing.error){
      return res.status(400).send({message:pricing.error});
    }

    const unitPrice = Number(equipment.rentalPrice);
    if(!Number.isFinite(unitPrice) || unitPrice < 0){
      return res.status(400).send({message:"Invalid equipment rental price."});
    }

    const totalPrice =
      Math.round(unitPrice * pricing.units * 100) / 100;

    const booking = {
      equipmentId: equipmentObjectId,
      equipmentName: equipment.name,
      customerId,
      ownerId: equipment.ownerId,
      rentalType: equipment.rentalType,
      startDate,
      endDate,
      units: pricing.units,
      unitPrice,
      totalPrice,
      status: "PENDING",
      createdAt: new Date().toISOString(),
    };

    const result = await bookingsCollection.insertOne(booking);
    res.status(201).send({
      ...result,
      booking: {
        ...booking,
        id: String(result.insertedId),
        equipmentId,
      },
    });
  }catch(error){
    console.error("Failed to create booking:", error);
    res.status(500).send({message:"Failed to create booking."});
  }
})

app.put("/bookings/:id/status",verifyToken,async(req,res)=>{
  const id = String(req.params.id || "").trim();
  const status = String(req.body?.status || "").trim().toUpperCase();
  const ownerId = String(req.body?.ownerId || req.query.ownerId || "").trim();

  if(!ObjectId.isValid(id)){
    return res.status(400).send({message:"Invalid booking id."});
  }

  if(!RENTAL_STATUSES.includes(status)){
    return res.status(400).send({message:"Invalid booking status."});
  }

  try{
    const filter = { _id: new ObjectId(id) };
    if(ownerId){
      filter.ownerId = ownerId;
    }

    const result = await bookingsCollection.updateOne(filter, {
      $set: {
        status,
        updatedAt: new Date().toISOString(),
      },
    });

    if(result.matchedCount === 0){
      return res.status(404).send({message:"Booking not found."});
    }

    res.send({
      acknowledged: result.acknowledged,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      status,
    });
  }catch(error){
    console.error("Failed to update booking status:", error);
    res.status(500).send({message:"Failed to update booking status."});
  }
})



app.get("/users",verifyToken,async(req,res)=>{
  // const query={}
  const result = await allUsersCollection.find({}).toArray()
  res.send(result)
})

app.patch("/userstatus",verifyToken,async(req,res)=>{
  const {userId,nextStatus} = req.body
  console.log(userId,nextStatus)
  const result = await allUsersCollection.updateOne({_id:new ObjectId(userId) },{$set:{
    status:nextStatus
    
  }})
  console.log(result)
  res.send(result)
})

app.patch("/updateroles",verifyToken, async(req,res)=>{
  const {userId,nextRole} = req.body
  console.log(userId,nextRole)
   const result = await allUsersCollection.updateOne({_id:new ObjectId(userId) },{$set:{
    role:nextRole
  }})
  res.send(result)
})







app.get('/', (req, res) => {
  res.send('Running Express ');
});

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`Example app listening on port ${port}`);
  });
}

export default app;