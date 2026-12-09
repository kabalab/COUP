const firebaseConfig = {
  apiKey: "AIzaSyCJhQk0HFcjLMG72nO0mHzhx1QXdHEGFSg",
  authDomain: "coup-59a9d.firebaseapp.com",
  projectId: "coup-59a9d",
  storageBucket: "coup-59a9d.firebasestorage.app",
  messagingSenderId: "860418537347",
  appId: "1:860418537347:web:b8b8e861d7326b5717e8b6",
  measurementId: "G-HS3M6PLBGB"
};

firebase.initializeApp(firebaseConfig);
const dataBase = firebase.database();

/*
paths should be 

game (game name)/
---players (name)
------status (alive dead/spectating)
------cards (card names)
---------alive (true or false)
---started (true or fasle)
---turn (host starts plus ref to name)
---deck (number of cards in deck)
------card (should have each card thats in there)

*/

async function createGame(name, playerName){
    const refernce = await dataBase.ref("game").push({
        name: name,
        started: false,
        players: {name: playerName, status: "dead", cards: {name: "", alive:false}},
        turn: playerName,
        deck: {amount: 0, cards: {names:""}}
    });
}

createGame("test","kabalab");

dataBase.ref("games").on("value", function (snapshot) {
  const data = snapshot.exists() ? snapshot.val() : {};
  console.log(data); 
});