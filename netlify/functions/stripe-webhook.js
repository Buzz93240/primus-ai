const Stripe = require('stripe');
const admin = require('firebase-admin');

// Initialisation de Firebase Admin (une seule fois)
if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const db = admin.firestore();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  const sig = event.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let stripeEvent;
  try {
    stripeEvent = stripe.webhooks.constructEvent(event.body, sig, webhookSecret);
  } catch (err) {
    console.error('Erreur signature webhook Stripe:', err.message);
    return { statusCode: 400, body: `Webhook Error: ${err.message}` };
  }

  const appId = process.env.APP_ID || 'default-app-id';

  try {
    switch (stripeEvent.type) {
      case 'checkout.session.completed': {
        const session = stripeEvent.data.object;
        const uid = session.client_reference_id;
        const isSubscription = session.mode === 'subscription';
        const plan = isSubscription ? 'monthly' : 'season';

        if (uid) {
          const userRef = db.doc(`artifacts/${appId}/users/${uid}/profile/main`);
          await userRef.set(
            {
              plan,
              stripeCustomerId: session.customer || null,
              stripeSubscriptionId: session.subscription || null,
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
          console.log(`Utilisateur ${uid} passé sur le plan: ${plan}`);
        }
        break;
      }

      case 'customer.subscription.deleted':
      case 'invoice.payment_failed': {
        const obj = stripeEvent.data.object;
        const customerId = obj.customer;

        if (customerId) {
          const usersSnap = await db
            .collectionGroup('profile')
            .where('stripeCustomerId', '==', customerId)
            .get();

          const batch = db.batch();
          usersSnap.forEach((docSnap) => {
            batch.set(
              docSnap.ref,
              {
                plan: 'free',
                updatedAt: new Date().toISOString(),
              },
              { merge: true }
            );
          });
          await batch.commit();
          console.log(`Abonnement résilié/échoué pour customer ${customerId} -> retour en free`);
        }
        break;
      }

      default:
        console.log(`Événement Stripe ignoré: ${stripeEvent.type}`);
    }

    return { statusCode: 200, body: JSON.stringify({ received: true }) };
  } catch (err) {
    console.error('Erreur traitement webhook:', err);
    return { statusCode: 500, body: 'Internal Server Error' };
  }
};
