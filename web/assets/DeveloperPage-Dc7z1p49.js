import{m as D,r as a,u as M,j as e,P as O,d as p,o as _,f as q,S as L,B as f,I as g,T as N,X as k}from"./index-DAqCczFt.js";import{T as z,r as U,P as B,s as Y}from"./attachments-V5X85is6.js";import{K as x}from"./key-round-Bd12tRnF.js";import{Z as W}from"./zap-CsFT1w9-.js";import{C as X}from"./copy-CgP1R7fY.js";import{P as J}from"./play-DBEqUMwp.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const F=D("Terminal",[["polyline",{points:"4 17 10 11 4 5",key:"akl6gq"}],["line",{x1:"12",x2:"20",y1:"19",y2:"19",key:"q2wloq"}]]);function se({settings:m}){const[o,I]=a.useState("curl"),[d,H]=a.useState(""),[j,w]=a.useState("doctor@cmdanigeria.org"),[b,R]=a.useState("CMDA Verification: Hello {{first_name}}"),[T,K]=a.useState("<h2>Welcome to CMDA Nigeria</h2><p>Hello {{first_name}}, your verification code is <b>{{code}}</b>.</p>"),[A,E]=a.useState(`{
  "first_name": "Adaeze",
  "code": "849201"
}`),[l,v]=a.useState([]),[c,u]=a.useState(null),[S,P]=a.useState(!1),{notify:n}=M(),r=(m==null?void 0:m.delivery.publicUrl)??"https://newsletter.cmdanigeria.org",h={curl:{title:"cURL (Terminal / Bash)",code:`curl -X POST '${r}/api/v1/send' \\
  -H 'Content-Type: application/json' \\
  -H 'X-API-Key: YOUR_TRANSACTIONAL_API_KEY' \\
  -d '{
    "to": "doctor@cmdanigeria.org",
    "subject": "CMDA Portal Notification: Hello {{first_name}}",
    "html": "<h2>Welcome to CMDA Nigeria</h2><p>Hello {{first_name}}, your verification code is <b>{{code}}</b>.</p>",
    "variables": {
      "first_name": "Adaeze",
      "code": "849201"
    },
    "attachments": [
      {
        "filename": "receipt.pdf",
        "contentType": "application/pdf",
        "content": "JVBERi0xLjQK..."
      }
    ],
    "idempotencyKey": "evt_reg_\${RANDOM}"
  }'`},node:{title:"Node.js / TypeScript (Native Fetch or Axios)",code:`// Node.js 18+ / Next.js / NestJS / Express
import crypto from 'node:crypto';

async function sendEmail() {
  const apiKey = process.env.CMDA_DISPATCH_API_KEY || 'YOUR_TRANSACTIONAL_API_KEY';

  const response = await fetch('${r}/api/v1/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    },
    body: JSON.stringify({
      to: 'doctor@cmdanigeria.org',
      subject: 'CMDA Portal Notification: Hello {{first_name}}',
      html: '<h2>Welcome to CMDA Nigeria</h2><p>Hello {{first_name}}, your code is <b>{{code}}</b>.</p>',
      variables: {
        first_name: 'Adaeze',
        code: '849201',
      },
      // Optional: up to 5 base64 files, 5 MB total decoded
      // attachments: [{ filename: 'receipt.pdf', contentType: 'application/pdf', content: fs.readFileSync('receipt.pdf').toString('base64') }],
      idempotencyKey: crypto.randomUUID(), // Unique per business event
    }),
  });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(\`Dispatch failed (\${response.status}): \${errorData.message}\`);
  }

  const result = await response.json();
  console.log('Queued message ID:', result.id); // e.g. "b7e289... status: queued"
  return result;
}

sendEmail().catch(console.error);`},python:{title:"Python (requests / httpx)",code:`# Python 3
import os
import uuid
import requests

API_KEY = os.getenv("CMDA_DISPATCH_API_KEY", "YOUR_TRANSACTIONAL_API_KEY")
ENDPOINT = "${r}/api/v1/send"

payload = {
    "to": "doctor@cmdanigeria.org",
    "subject": "CMDA Portal Notification: Hello {{first_name}}",
    "html": "<h2>Welcome to CMDA Nigeria</h2><p>Hello {{first_name}}, your code is <b>{{code}}</b>.</p>",
    "variables": {
        "first_name": "Adaeze",
        "code": "849201"
    },
    # Optional: up to 5 base64 files, 5 MB total decoded
    # "attachments": [{"filename": "receipt.pdf", "contentType": "application/pdf", "content": base64.b64encode(open("receipt.pdf", "rb").read()).decode()}],
    "idempotencyKey": str(uuid.uuid4())
}

headers = {
    "Content-Type": "application/json",
    "X-API-Key": API_KEY
}

response = requests.post(ENDPOINT, json=payload, headers=headers, timeout=10)

if response.status_code == 200:
    print("Email successfully queued:", response.json())
else:
    print(f"Failed with HTTP {response.status_code}: {response.text}")`},php:{title:"PHP (Vanilla cURL)",code:`<?php
// Pure PHP
$apiKey = getenv('CMDA_DISPATCH_API_KEY') ?: 'YOUR_TRANSACTIONAL_API_KEY';

$payload = [
    'to' => 'doctor@cmdanigeria.org',
    'subject' => 'CMDA Portal Notification: Hello {{first_name}}',
    'html' => '<h2>Welcome to CMDA Nigeria</h2><p>Hello {{first_name}}, your code is <b>{{code}}</b>.</p>',
    'variables' => [
        'first_name' => 'Adaeze',
        'code' => '849201'
    ],
    'idempotencyKey' => bin2hex(random_bytes(16))
];

$ch = curl_init('${r}/api/v1/send');
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => json_encode($payload),
    CURLOPT_HTTPHEADER => [
        'Content-Type: application/json',
        'X-API-Key: ' . $apiKey
    ],
    CURLOPT_TIMEOUT => 10
]);

$response = curl_exec($ch);
$httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

if ($httpCode === 200) {
    echo "Message queued: " . $response . "\\n";
} else {
    echo "Error ($httpCode): " . $response . "\\n";
}
?>`},laravel:{title:"PHP / Laravel (Http Client)",code:`use Illuminate\\Support\\Facades\\Http;
use Illuminate\\Support\\Str;

$response = Http::withHeaders([
    'X-API-Key' => config('services.cmda_email.key'),
])->post('${r}/api/v1/send', [
    'to' => $user->email,
    'subject' => 'CMDA Portal: Hello {{first_name}}',
    'html' => view('emails.welcome', ['code' => $code])->render(),
    'variables' => [
        'first_name' => $user->first_name,
        'code' => $code,
    ],
    'idempotencyKey' => (string) Str::uuid(),
]);

if ($response->successful()) {
    $messageId = $response->json('id');
    \\Log::info("CMDA Email queued with ID: {$messageId}");
}`},go:{title:"Go (net/http)",code:`package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

func main() {
	payload := map[string]interface{}{
		"to":             "doctor@cmdanigeria.org",
		"subject":        "CMDA Portal Notification: Hello {{first_name}}",
		"html":           "<h2>Welcome</h2><p>Your code is <b>{{code}}</b>.</p>",
		"variables":      map[string]string{"first_name": "Adaeze", "code": "849201"},
		"idempotencyKey": fmt.Sprintf("evt_%d", time.Now().UnixNano()),
	}

	body, _ := json.Marshal(payload)
	req, _ := http.NewRequest("POST", "${r}/api/v1/send", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-API-Key", "YOUR_TRANSACTIONAL_API_KEY")

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()

	respBody, _ := io.ReadAll(resp.Body)
	fmt.Printf("HTTP Status %s: %s\\n", resp.Status, string(respBody))
}`},dotnet:{title:"C# / .NET 8 (HttpClient)",code:`using System.Net.Http.Json;

using var client = new HttpClient();
client.DefaultRequestHeaders.Add("X-API-Key", "YOUR_TRANSACTIONAL_API_KEY");

var payload = new {
    to = "doctor@cmdanigeria.org",
    subject = "CMDA Portal Notification: Hello {{first_name}}",
    html = "<h2>Welcome to CMDA Nigeria</h2><p>Hello {{first_name}}, code is <b>{{code}}</b>.</p>",
    variables = new { first_name = "Adaeze", code = "849201" },
    idempotencyKey = Guid.NewGuid().ToString()
};

var response = await client.PostAsJsonAsync("${r}/api/v1/send", payload);
var content = await response.Content.ReadAsStringAsync();

if (response.IsSuccessStatusCode) {
    Console.WriteLine($"Message Queued: {content}");
} else {
    Console.WriteLine($"Error ({response.StatusCode}): {content}");
}`}};async function $(){if(!d){n("Enter your Transactional API Key to test","error");return}P(!0),u(null);const t=performance.now();try{let s={};try{s=JSON.parse(A)}catch{throw new Error("Variables must be valid JSON")}const i=await fetch(`${r}/api/v1/send`,{method:"POST",headers:{"Content-Type":"application/json","X-API-Key":d.trim()},body:JSON.stringify({to:j.trim(),subject:b,html:T,variables:s,...l.length?{attachments:Y(l)}:{},idempotencyKey:`sandbox_${Date.now()}_${Math.random().toString(36).slice(2,7)}`})}),C=Math.round(performance.now()-t),y=await i.text();u({status:i.status,body:y,timeMs:C}),i.ok?n("Test email queued successfully!"):n(`API returned HTTP ${i.status}`,"error")}catch(s){u({status:0,body:s instanceof Error?s.message:"Network error",timeMs:Math.round(performance.now()-t)}),n(s instanceof Error?s.message:"Test failed","error")}finally{P(!1)}}return e.jsxs("div",{className:"developer-hub",children:[e.jsx(O,{title:"Developer Documentation & API Hub",description:"Integrate CMDA email dispatch directly into any portal, application, or backend regardless of your technology stack.",actions:e.jsx(p,{icon:x,onClick:()=>_("settings?tab=keys"),children:"Manage API Keys"})}),e.jsxs("div",{className:"metrics-grid four",style:{marginBottom:25},children:[e.jsxs("div",{className:"metric",children:[e.jsxs("div",{className:"metric-head",children:[e.jsx(x,{size:16}),e.jsx("span",{children:"Auth Scheme"})]}),e.jsx("b",{children:"X-API-Key"}),e.jsx("small",{children:"Header-based key"})]}),e.jsxs("div",{className:"metric",children:[e.jsxs("div",{className:"metric-head",children:[e.jsx(W,{size:16}),e.jsx("span",{children:"Rate Limit"})]}),e.jsx("b",{children:"120 req/min"}),e.jsx("small",{children:"Per API key"})]}),e.jsxs("div",{className:"metric",children:[e.jsxs("div",{className:"metric-head",children:[e.jsx(q,{size:16}),e.jsx("span",{children:"Idempotency"})]}),e.jsx("b",{children:"Built-in"}),e.jsx("small",{children:"Zero duplicate sends"})]}),e.jsxs("div",{className:"metric",children:[e.jsxs("div",{className:"metric-head",children:[e.jsx(z,{size:16}),e.jsx("span",{children:"Queue Latency"})]}),e.jsx("b",{children:"< 50ms"}),e.jsx("small",{children:"Direct into SES queue"})]})]}),e.jsxs("div",{className:"api-reference",children:[e.jsxs("section",{className:"panel pad",children:[e.jsx(L,{title:"Single Send Endpoint",description:"POST /api/v1/send · Queue an automated transactional email",action:e.jsx(f,{tone:"active",children:"Production API"})}),e.jsx("p",{style:{marginTop:8,fontSize:13,lineHeight:1.8},children:"Use this endpoint to trigger order confirmations, member receipts, password resets, welcome notes, or emergency broadcasts from external platforms."}),e.jsx("div",{style:{display:"flex",gap:6,margin:"20px 0 10px",flexWrap:"wrap"},children:[["curl","cURL / Shell"],["node","Node.js / TS"],["python","Python"],["php","PHP"],["laravel","Laravel"],["go","Go"],["dotnet","C# (.NET)"]].map(([t,s])=>e.jsx("button",{type:"button",className:`btn sm ${o===t?"primary":""}`,onClick:()=>I(t),style:{fontWeight:o===t?700:500},children:s},t))}),e.jsxs("div",{className:"code-toolbar",children:[e.jsx("span",{children:h[o].title}),e.jsx(p,{small:!0,icon:X,onClick:async()=>{try{await navigator.clipboard.writeText(h[o].code),n("Snippet copied to clipboard")}catch{n("Could not copy to clipboard","error")}},children:"Copy Snippet"})]}),e.jsx("pre",{className:"api-code",children:h[o].code}),e.jsx("h3",{style:{marginTop:28,fontSize:14},children:"JSON Request Body Specification"}),e.jsxs("table",{className:"product-table",style:{marginTop:10},children:[e.jsx("thead",{children:e.jsxs("tr",{children:[e.jsx("th",{children:"Field"}),e.jsx("th",{children:"Type"}),e.jsx("th",{children:"Required"}),e.jsx("th",{children:"Description"})]})}),e.jsx("tbody",{children:[["to","string","Yes","Valid recipient email address (RFC 5322)."],["subject","string","Yes","Subject line. Can contain merge tags such as {{first_name}} or {{invoice_no}}."],["html","string","Yes","HTML message content. Supports inline CSS styling and merge tags."],["variables","object","No","JSON dictionary of key-value pairs replacing {{key}} tokens in subject and html."],["attachments","array","No","Up to 5 base64-encoded files (5 MB total decoded). Each item: { filename, contentType, content }."],["idempotencyKey","string","Yes","Unique client identifier (8-100 characters). Safe to retry; ensures a recipient is never emailed twice for the same event."]].map(t=>e.jsxs("tr",{children:[e.jsx("td",{children:e.jsx("code",{children:t[0]})}),e.jsx("td",{children:e.jsx("small",{children:t[1]})}),e.jsx("td",{children:e.jsx("b",{children:t[2]})}),e.jsx("td",{children:t[3]})]},t[0]))})]}),e.jsx("h3",{style:{marginTop:28,fontSize:14},children:"HTTP Response Codes"}),e.jsxs("table",{className:"product-table",style:{marginTop:10},children:[e.jsx("thead",{children:e.jsxs("tr",{children:[e.jsx("th",{children:"HTTP Code"}),e.jsx("th",{children:"Status"}),e.jsx("th",{children:"Explanation"})]})}),e.jsx("tbody",{children:[["200 OK","Success",'Message was queued successfully. Returns {"id": "uuid", "status": "queued"}.'],["400 Bad Request","Validation Error","Invalid email address, missing required parameters, or recipient is suppressed."],["401 Unauthorized","Auth Error","Missing, malformed, or revoked X-API-Key header."],["409 Conflict","Idempotency Conflict","The idempotencyKey was already submitted with different subject/html/variables/attachments."],["429 Rate Limit","Throttled","Key sent more than 120 requests in the current minute window. Retry with exponential backoff."]].map(t=>e.jsxs("tr",{children:[e.jsx("td",{children:e.jsx("code",{children:t[0]})}),e.jsx("td",{children:e.jsx(f,{tone:t[0].startsWith("200")?"active":"alert",children:t[1]})}),e.jsx("td",{children:t[2]})]},t[0]))})]})]}),e.jsxs("aside",{className:"panel pad api-notes",children:[e.jsxs("div",{style:{display:"flex",alignItems:"center",gap:8,marginBottom:16},children:[e.jsx(F,{size:22,style:{color:"var(--blue)"}}),e.jsx("h2",{style:{margin:0,fontSize:16},children:"Interactive API Sandbox"})]}),e.jsx("p",{style:{fontSize:11,color:"var(--mute)",lineHeight:1.7,marginBottom:16},children:"Test your transactional API key right here from your browser without opening a terminal."}),e.jsx(g,{label:"X-API-Key",type:"password",placeholder:"Paste your api_... key",value:d,onChange:t=>H(t.target.value),required:!0}),e.jsx(g,{label:"Recipient Email (to)",type:"email",value:j,onChange:t=>w(t.target.value),required:!0}),e.jsx(g,{label:"Subject Line",value:b,onChange:t=>R(t.target.value),required:!0}),e.jsx(N,{label:"HTML Content",rows:3,className:"code-input",value:T,onChange:t=>K(t.target.value),required:!0}),e.jsx(N,{label:"Variables (JSON)",rows:3,className:"code-input",value:A,onChange:t=>E(t.target.value)}),e.jsxs("div",{style:{marginTop:10},children:[e.jsxs("label",{className:"field",children:[e.jsx("span",{children:"Attachments (optional, max 5 files / 5 MB)"}),e.jsx("input",{type:"file",multiple:!0,onChange:async t=>{const s=t.currentTarget;try{v(await U(s.files,l))}catch(i){n(i instanceof Error?i.message:"Could not attach file","error")}finally{s.value=""}}})]}),l.length?e.jsx("div",{style:{display:"flex",flexWrap:"wrap",gap:6,marginTop:6},children:l.map((t,s)=>e.jsxs("span",{style:{display:"inline-flex",alignItems:"center",gap:4,fontSize:11,padding:"2px 8px",borderRadius:6,border:"1px solid var(--line)",background:"var(--surface2)"},children:[e.jsx(B,{size:12})," ",t.filename," (",Math.max(1,Math.round(t.sizeBytes/1024))," KB)",e.jsx("button",{type:"button","aria-label":`Remove ${t.filename}`,onClick:()=>v(i=>i.filter((C,y)=>y!==s)),style:{background:"none",border:0,cursor:"pointer",padding:0,color:"inherit"},children:e.jsx(k,{size:12})})]},`${t.filename}-${s}`))}):null]}),e.jsx(p,{primary:!0,icon:J,disabled:S||!d,onClick:$,style:{width:"100%",marginTop:12},children:S?"Sending request…":"Execute Test Send"}),c?e.jsxs("div",{style:{marginTop:18,padding:12,borderRadius:8,background:"var(--surface2)",border:"1px solid var(--line)"},children:[e.jsxs("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6},children:[e.jsxs(f,{tone:c.status===200?"active":"alert",children:["HTTP ",c.status]}),e.jsxs("small",{className:"muted",children:[c.timeMs,"ms"]})]}),e.jsx("pre",{className:"api-code",style:{maxHeight:150,fontSize:10,margin:0},children:c.body})]}):null,e.jsx("hr",{style:{margin:"24px 0",border:0,borderTop:"1px solid var(--line)"}}),e.jsxs("div",{style:{display:"flex",alignItems:"center",gap:8,marginBottom:12},children:[e.jsx(x,{size:20,style:{color:"var(--blue)"}}),e.jsx("h3",{style:{margin:0,fontSize:14},children:"Need an API Key?"})]}),e.jsx("p",{style:{fontSize:11,color:"var(--mute)",lineHeight:1.7,marginBottom:14},children:"Create dedicated scoped keys for your staging and production applications under Settings."}),e.jsx(p,{onClick:()=>_("settings?tab=keys"),children:"Generate New API Key"})]})]})]})}export{se as DeveloperPage};
