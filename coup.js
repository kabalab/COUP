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
---players 
------name
---------status (alive dead/spectating)
---------cards (card names)
------------alive (true or false)
---started (true or fasle)
---turn (host starts plus ref to name)
---deck (number of cards in deck)
------card (should have each card thats in there)

acounts/
---user 
------name
------password

*/

async function createGame(name, playerName){
    const refernce = await dataBase.ref("game").push({
        name: name,
        host: playerName,
        started: false,
        players: {[playerName]: {status: "dead", cards: {}}},
        turn: playerName,
        deck: {amount: 0, cards: []}
    });
}

dataBase.ref("game").on("value", function (snapshot) {
  data = snapshot.exists() ? snapshot.val() : {};
  console.log(data);
  showGames(data);
});

async function deleteGame(gameKey){
    await dataBase.ref(`game/${gameKey}`).remove();
}

async function leaveGame(gameKey){
    await dataBase.ref(`game/${gameKey}/players/${username}`).remove();
}

async function joinGame(gameKey){
    if (!username) {
        alert("Please enter a username first!");
        return;
    }

    try {
        const playerRef = dataBase.ref(`game/${gameKey}/players/${username}`);

        const snapshot = await playerRef.once("value");

        if (snapshot.exists()) {
            alert("ALREADY IN GAME CHEATER");
            return;
        }

        await playerRef.set({
            status: "dead",
            cards: {}
        });

    } catch (error) {
        console.error("Error joining game:", error);
    }
}

async function spectateGame(gameKey){
    const gameRef = dataBase.ref(`game/${gameKey}`);

    try {
        const result = await gameRef.transaction(game => {
            if (!game || !game.players) return;

            let otherPlayers = Object.keys(game.players).filter(
                name => name !== username &&
                game.players[name].status !== "spectating"
            );

            if (otherPlayers.length === 0) {
                return;
            }

            if (game.host === username) {
                game.host = otherPlayers[0];
            }

            game.players[username].status = "spectating";

            return game;
        });

        if (!result.committed) {
            alert("You cannot spectate without another active player!");
            return;
        }
    } catch (error) {
        console.error("Error spectating:", error);
    }
}

async function playGame(gameKey){
    const playerRef = dataBase.ref(`game/${gameKey}/players/${username}`);

    await playerRef.update({
        status: "dead"
    });
}

function showGames(data){
    document.querySelectorAll(".game").forEach(game => {
        game.remove();
    });
    for (let key of Object.keys(data)){
        let game = data[key];
        let div = document.createElement("div");
        div.classList.add("game");
        let numPlayers = Object.keys(game["players"]).length;
        let playersNamesIn = [];
        let playersNamesOut = [];
        for (let playerName of Object.keys(game["players"])){
            if (game["players"][playerName]["status"] == "dead"){
                playersNamesIn.push(playerName);
            } else {
                playersNamesOut.push(playerName);
            }
        }

        let buttonText;
        let buttonFunction;

        if (game["started"]) {
            buttonText = "spectate";
            buttonFunction = () => spectateGame(key);
        } else if (playersNamesIn.includes(username)) {
            buttonText = "spectate";
            buttonFunction = () => spectateGame(key);
        } else if (playersNamesOut.includes(username)){
            buttonText = "play";
            buttonFunction = () => playGame(key);
        } else {
            buttonText = "join game";
            buttonFunction = () => joinGame(key);
        }

        let peopleTextInGame = `${
            (playersNamesIn.includes(username) || playersNamesOut.includes(username)) 
                ? playersNamesIn.join(" ") + " is in the game"
                : playersNamesIn.length + ((playersNamesIn.length == 1) ? " person" : " people") + " in game"
        }`
        let peopleTextSpectating = `${
            (playersNamesOut.length > 0) 
                ? ((playersNamesIn.includes(username) || playersNamesOut.includes(username))
                    ? playersNamesOut.join(" ") + " spectating game" 
                    : playersNamesOut.length + ((playersNamesOut.length == 1) ? " person is" : " people are") + " spectating game")
                : ""
        }`

        let leaveButton = `<button class='gameButton' id = 'leaveButton'>${(game["host"] == username) ? "Delete the game" : "Leave the game"}</buton>`

        div.innerHTML = `
            <h1>${game["name"]}</h1>
            <h3>${game["started"] ? "In progress" : "Not started"}</h3>
            <h3>${peopleTextInGame}</h3>
            <h3>${peopleTextSpectating}</h3>
            ${(playersNamesIn.includes(username) || playersNamesOut.includes(username) ? leaveButton : "")}
            <button class="gameButton" id = "dynamicButton">${buttonText}</button>
        `;

        div.querySelector("#dynamicButton")?.addEventListener("click", buttonFunction);
        div.querySelector("#leaveButton")?.addEventListener("click", () => ((game["host"] == username) ? deleteGame(key) : leaveGame(key)));

        console.log(game);
        document.body.appendChild(div)
    }
}