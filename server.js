const express = require("express");
const cors = require("cors");
const admin = require("firebase-admin");
const bcrypt = require('bcryptjs');

const serviceAccount = require("./serviceAccountKey.json");

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

/*
========================================
HOME
========================================
*/
app.get("/", (req, res) => {
    res.sendFile(__dirname + "/login.html");
});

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

app.get("/dashboard.html", (req, res) => {
    res.sendFile(__dirname + "/dashboard.html");
});

/*
========================================
SUBMIT REQUEST
========================================
*/
app.post("/submit-request", async (req, res) => {

    try {

        console.log("BODY:", req.body);

        let {
            name,
            studentId,
            course,
            fcmToken
        } = req.body;

        name = String(name || "").trim();
        studentId = String(studentId || "").trim();
        course = String(course || "").trim();

        if (!name || !studentId || !course) {

            return res.status(400).json({
                error: "Complete all fields"
            });
        }

        /*
        ========================================
        CHECK EXISTING ACTIVE QUEUE
        ========================================
        */
        const existingSnapshot = await db
            .collection("queue_requests")
            .where("studentId", "==", studentId)
            .get();

        const existingRequest = existingSnapshot.docs
            .map(doc => ({
                id: doc.id,
                ...doc.data()
            }))
            .find(item =>
                item.status === "WAITING" ||
                item.status === "SERVING"
            );

        if (existingRequest) {

            return res.status(409).json({
                error: "You already have an active queue number.",
                queueNo: existingRequest.queueNo,
                requestId: existingRequest.id,
                name: existingRequest.name,
                studentId: existingRequest.studentId,
                course: existingRequest.course
            });
        }

        /*
        ========================================
        GENERATE NEXT QUEUE NUMBER
        ========================================
        */
        const counterRef =
            db.collection("meta")
                .doc("queue_counter");

        const requestRef =
            db.collection("queue_requests")
                .doc();

        const finalQueueNo =
            await db.runTransaction(async (transaction) => {

                const counterDoc =
                    await transaction.get(counterRef);

                let lastNumber = 0;

                if (counterDoc.exists) {
                    lastNumber =
                        counterDoc.data().lastNumber || 0;
                }

                const nextNumber =
                    lastNumber + 1;

                const queueNo =
                    String(nextNumber).padStart(3, "0");

                transaction.set(counterRef, {
                    lastNumber: nextNumber
                }, { merge: true });

                transaction.set(requestRef, {

                    name: name,
                    studentId: studentId,
                    course: course,
                    fcmToken: fcmToken || "",

                    queueNo: queueNo,
                    queueNumber: nextNumber,

                    status: "WAITING",

                    createdAt:
                        admin.firestore.FieldValue.serverTimestamp()
                });

                return queueNo;
            });

        /*
        ========================================
        SUCCESS
        ========================================
        */
        res.json({

            success: true,
            message: "Queue submitted",

            queueNo: finalQueueNo,
            requestId: requestRef.id
        });

    } catch (error) {

        console.error("SUBMIT ERROR:", error);

        res.status(500).json({
            error: "Failed to submit request"
        });
    }
});

/*
========================================
GET REQUESTS
========================================
*/
app.get("/requests", async (req, res) => {

    try {

        const snapshot =
            await db.collection("queue_requests").get();

        const data =
            snapshot.docs
                .map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
                .sort((a, b) =>
                    Number(a.queueNumber || 0) -
                    Number(b.queueNumber || 0)
                );

        res.json(data);

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error: "Failed to fetch requests"
        });
    }
});

/*
========================================
SEND FCM
========================================
*/
async function sendNotification(
    token,
    title,
    body
) {

    try {

        if (!token) return;

        await admin.messaging().send({

            token: token,

            notification: {
                title: title,
                body: body
            }
        });

        console.log("Notification sent");

    } catch (error) {

        console.error("FCM ERROR:", error.message);
    }
}

/*
========================================
CALL NUMBER
========================================
*/
app.post("/call-number", async (req, res) => {

    try {

        const snapshot =
            await db.collection("queue_requests").get();

        const all =
            snapshot.docs.map(doc => ({
                id: doc.id,
                ref: doc.ref,
                data: doc.data()
            }));

        const serving =
            all.find(item =>
                item.data.status === "SERVING"
            );

        if (serving) {

            return res.json({
                message: "Already serving"
            });
        }

        const waiting =
            all.filter(item =>
                item.data.status === "WAITING"
            )
            .sort((a, b) =>
                Number(a.data.queueNumber) -
                Number(b.data.queueNumber)
            );

        if (waiting.length === 0) {

            return res.json({
                message: "No waiting student"
            });
        }

        const next =
            waiting[0];

        await next.ref.update({

            status: "SERVING",

            calledAt:
                admin.firestore.FieldValue.serverTimestamp()
        });

        /*
        ========================================
        UPDATE MONITOR
        ========================================
        */
        await db.collection("queue_monitor")
    .doc("current")
    .set({

        currentServing: String(next.data.queueNo),

        currentName: String(next.data.name),

        currentStudentId: String(next.data.studentId),

        currentCourse: String(next.data.course || "-"),

        window: "A",

        updatedAt:
            admin.firestore.FieldValue.serverTimestamp()
    });

console.log(
    "QUEUE MONITOR UPDATED:",
    next.data.queueNo
);

        /*
        ========================================
        SEND NOTIFICATION
        ========================================
        */
        await sendNotification(
            next.data.fcmToken,
            "Queue Alert",
            `Your queue number ${next.data.queueNo} is now serving.`
        );

        res.json({
            success: true
        });

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error: "Failed to call number"
        });
    }
});

/*
========================================
NEXT
========================================
*/
app.post("/call-next", async (req, res) => {

    try {

        const servingSnapshot =
            await db.collection("queue_requests")
                .where("status", "==", "SERVING")
                .limit(1)
                .get();

        if (!servingSnapshot.empty) {

            await servingSnapshot.docs[0].ref.update({

                status: "DONE",

                doneAt:
                    admin.firestore.FieldValue.serverTimestamp()
            });
        }

        const waitingSnapshot =
            await db.collection("queue_requests")
                .where("status", "==", "WAITING")
                .get();

        const waiting =
            waitingSnapshot.docs
                .map(doc => ({
                    id: doc.id,
                    ref: doc.ref,
                    data: doc.data()
                }))
                .sort((a, b) =>
                    Number(a.data.queueNumber) -
                    Number(b.data.queueNumber)
                );

        if (waiting.length === 0) {

            await db.collection("queue_monitor")
                .doc("current")
                .set({

                    currentServing: "000",
                    currentName: "-",
                    currentStudentId: "-",
                    currentCourse: "-",
                    window: "A",

                    updatedAt:
                        admin.firestore.FieldValue.serverTimestamp()
                });

            return res.json({
                message: "No next student"
            });
        }

        const next =
            waiting[0];

        await next.ref.update({

            status: "SERVING",

            calledAt:
                admin.firestore.FieldValue.serverTimestamp()
        });

        await db.collection("queue_monitor")
            .doc("current")
            .set({

                currentServing: next.data.queueNo,
                currentName: next.data.name,
                currentStudentId: next.data.studentId,
                currentCourse: next.data.course,
                window: "A",

                updatedAt:
                    admin.firestore.FieldValue.serverTimestamp()
            });

        await sendNotification(
            next.data.fcmToken,
            "Queue Alert",
            `Your queue number ${next.data.queueNo} is now serving.`
        );

        res.json({
            success: true
        });

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error: "Failed to call next"
        });
    }
});

/*
========================================
DONE CURRENT
========================================
*/
app.post("/done-current", async (req, res) => {

    try {

        const snapshot =
            await db.collection("queue_requests")
                .where("status", "==", "SERVING")
                .limit(1)
                .get();

        if (snapshot.empty) {

            return res.json({
                message: "No current serving"
            });
        }

        await snapshot.docs[0].ref.update({

            status: "DONE",

            doneAt:
                admin.firestore.FieldValue.serverTimestamp()
        });

        await db.collection("queue_monitor")
            .doc("current")
            .set({

                currentServing: "000",
                currentName: "-",
                currentStudentId: "-",
                currentCourse: "-",
                window: "A",

                updatedAt:
                    admin.firestore.FieldValue.serverTimestamp()
            });

        res.json({
            success: true
        });

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error: "Failed"
        });
    }
});

/*
========================================
MISSED
========================================
*/
app.post("/missed", async (req, res) => {

    try {

        const snapshot =
            await db.collection("queue_requests")
                .where("status", "==", "SERVING")
                .limit(1)
                .get();

        if (snapshot.empty) {

            return res.json({
                message: "No serving queue"
            });
        }

        await snapshot.docs[0].ref.update({

            status: "MISSED",

            missedAt:
                admin.firestore.FieldValue.serverTimestamp()
        });

        await db.collection("queue_monitor")
            .doc("current")
            .set({

                currentServing: "000",
                currentName: "-",
                currentStudentId: "-",
                currentCourse: "-",
                window: "A",

                updatedAt:
                    admin.firestore.FieldValue.serverTimestamp()
            });

        res.json({
            success: true
        });

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error: "Failed"
        });
    }
});

/*
========================================
QUEUE MONITOR
========================================
*/
app.get("/queue-monitor", async (req, res) => {

    try {

        const doc =
            await db.collection("queue_monitor")
                .doc("current")
                .get();

        if (!doc.exists) {

            return res.json({

                currentServing: "000",
                currentName: "-",
                currentStudentId: "-",
                currentCourse: "-",
                window: "A"
            });
        }

        res.json(doc.data());

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error: "Failed"
        });
    }
});

app.get('/reset-password', async (req, res) => {

    const snapshot = await db
        .collection('admins')
        .get();

    if(snapshot.empty){

        return res.send("No admin found");

    }

    const doc = snapshot.docs[0];

    await db.collection('admins')
        .doc(doc.id)
        .update({

            password: bcrypt.hashSync(
                "admin123",
                10
            )

        });

    res.send("Password reset to admin123");

});

/*
========================================
START SERVER
========================================
*/
app.listen(3000, () => {

    console.log("====================================");
    console.log("Queue server running");
    console.log("http://localhost:3000/");
    console.log("====================================");
});