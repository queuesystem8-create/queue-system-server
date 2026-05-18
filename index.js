const express = require('express');
const admin = require('firebase-admin');
const serviceAccount = require('./serviceAccountKey.json');
const cors = require('cors');
const bcrypt = require('bcryptjs');

const app = express();
const PORT = 3000;

app.use(express.static(__dirname));
app.use(express.json());
app.use(cors());

// Initialize Firebase Admin SDK
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();


// Admin login route    
app.post('/admin/login', async (req, res) => {

    const { email, password } = req.body;

    try {

        const snapshot = await db
            .collection('admins')
            .where('email', '==', email)
            .get();

        if(snapshot.empty){

            return res.status(401).json({
                message:"Invalid email or password"
            });

        }

        const adminDoc = snapshot.docs[0];

        const adminData = adminDoc.data();

        const match = bcrypt.compareSync(
            password,
            adminData.password
        );

        if(!match){

            return res.status(401).json({
                message:"Invalid email or password"
            });

        }

        res.json({
            message:"Login successful"
        });

    } catch(error){

        console.error(error);

        res.status(500).json({
            message:"Server error"
        });

    }

});

// Test route
app.get('/', (req, res) => {
    res.sendFile(__dirname + '/login.html');
});

// Get all queue requests
app.get('/requests', async (req, res) => {

    try {

        const snapshot = await db.collection('queue_requests').get();

        const requests = snapshot.docs.map(doc => ({
            id:doc.id,
            ...doc.data()
        }));

        res.json(requests);

    } catch(error){

        console.error(error);
        res.status(500).json({error:"Failed to fetch requests"});

    }

});

app.post("/submit-request", async (req, res) => {
    try {
        console.log("BODY RECEIVED:", req.body);

        const { name, studentId, examType, receiptUrl, paidAmount, remainingBalance } = req.body;

        if (!name || !studentId || !examType || !receiptUrl) {
            return res.status(400).json({ error: "Missing fields" });
        }

        const docRef = await db.collection("queue_requests").add({
    name,
    studentId,
    examType,
    receiptUrl,
    paidAmount: paidAmount || 0,
    remainingBalance: remainingBalance || 0,
    status: "PENDING",
    createdAt: admin.firestore.FieldValue.serverTimestamp()
});

res.status(200).json({
    message: "Request submitted successfully",
    requestId: docRef.id
});

    } catch (error) {
        console.error("SERVER ERROR:", error);
        res.status(500).json({ error: error.message });
    }
});

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});

app.post('/admin/change-password', async (req, res) => {

    const {
        newPassword,
        newEmail
    } = req.body;

    try {

        const snapshot = await db
            .collection('admins')
            .limit(1)
            .get();

        if(snapshot.empty){

            return res.status(404).json({
                message:"Admin not found"
            });

        }

        const doc = snapshot.docs[0];

        await db.collection('admins')
            .doc(doc.id)
            .update({

                email: newEmail,

                password: bcrypt.hashSync(
                    newPassword,
                    10
                )

            });

        res.json({
            message:"Password updated successfully"
        });

    } catch(error){

        console.error(error);

        res.status(500).json({
            message:"Server error"
        });

    }

});

app.get('/queue-status', async (req, res) => {

    try{

        const snapshot = await db.collection('queue_requests')
            .where('status','==','APPROVED')
            .orderBy('queueNo','asc')
            .get();

        const approved = snapshot.docs.map(doc => doc.data());

        const nowServing = approved.length > 0 ? approved[0].queueNo : 0;

        res.json({
            nowServing: nowServing,
            approved: approved
        });

    }catch(error){
        console.error(error);
        res.status(500).json({error:"Failed to get queue status"});
    }

});

app.post('/call-next', async (req,res)=>{

    try{

        const snapshot = await db.collection('queue_requests')
            .where('status','==','APPROVED')
            .orderBy('queueNo','asc')
            .limit(1)
            .get();

        if(snapshot.empty){
            return res.json({message:"No queue"});
        }

        const doc = snapshot.docs[0];

        await db.collection('queue_requests')
            .doc(doc.id)
            .update({
                status:'CALLED'
            });

        res.json({
            message:"Next queue called",
            queueNo: doc.data().queueNo
        });

    }catch(error){

        console.error(error);
        res.status(500).json({error:"Failed to call next queue"});

    }

});