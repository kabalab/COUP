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
let data;
let username = document.getElementById("user").value;

function setUsername(name){
    username = name;
    showGames(data);
}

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
        players: {player: {name: playerName, status: "dead", cards: {name: "", alive:false}}},
        turn: playerName,
        deck: {amount: 0, cards: {names:""}}
    });
}

dataBase.ref("game").on("value", function (snapshot) {
  data = snapshot.exists() ? snapshot.val() : {};
  console.log(data);
  showGames(data);
});

// function loopThroughDict(dict){
//     for (let key of Object.keys(dict)){
//         // console.log(dict[key],(typeof(dict[key]) === 'object'),typeof(dict[key]));
//         console.log(key,((typeof(dict[key]) === `object`) ? loopThroughDict(dict[key]) : typeof(dict[key])));
//     }
// }

function showGames(data){
    for (let key of Object.keys(data)){
        let game = data[key];
        let div = document.createElement("div");
        let numPlayers = Object.keys(game["players"]).length;
        let playersIn = [];
        for (let playerkey of Object.keys(game["players"])){
            playersIn.push(game["players"][playerkey]["name"]);
        }
        div.innerHTML = `<h1>${(game["started"]) ? "In progress" : "Not started"}</h1><h2>${numPlayers} ${(numPlayers == 1) ? "person" : "people"} in game</h2><button>${(playersIn.includes(username)) ? "in game" : "not in game"}`;
        console.log(game);
        document.body.appendChild(div)
    }
}

// createGame("test","kabalab");
