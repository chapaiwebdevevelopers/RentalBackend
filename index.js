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


// Call this only when your application terminates
// export async function disconnectFromMongoDB() {
//   await client.close();
// }

app.post("/addequipments",async(req,res)=>{
    const equipments = req.body;
    console.log(equipments)
    const result = await equipmentsCollection.insertOne(equipments);
    console.log(result)
    res.send(result)
})
app.get("/equipments",async(req,res)=>{
    const query={}
    if(req.query.ownerId){
        query.ownerId = {
      $regex: `^${req.query.ownerId}$`,
      $options: "i"
    };
    }

    const result=await equipmentsCollection.find(query).toArray()
    res.send(result)
})
app.delete("/equipments/:id",async(req,res)=>{
  const id = req.params.id;
  console.log(id)
  const result = await equipmentsCollection.deleteOne({_id:new ObjectId(id)})
  res.send(result)
})












app.get('/', (req, res) => {
  res.send('Running Express ');
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});