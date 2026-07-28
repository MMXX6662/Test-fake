let timer=60;
function startGame(){
let n=document.getElementById("name").value.trim();
if(!n){alert("请输入昵称");return;}
localStorage.setItem("player",n);
window.location.href="chat.html";
}
support.onclick=()=>supportBox.style.display="flex";
function closeSupport(){supportBox.style.display="none";}