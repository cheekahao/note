"use strict";(self.rspackChunknote=self.rspackChunknote||[]).push([["r"],{Nn(t,e,r){function a(t,e){t.accDescr&&e.setAccDescription?.(t.accDescr),t.accTitle&&e.setAccTitle?.(t.accTitle),t.title&&e.setDiagramTitle?.(t.title)}(0,r.r("Ih").K)(a,"populateCommonDb"),r.d(e,{},{S:a})},ln(t,e,r){var a=r.r("Nn"),i=r.r("Zp"),l=r.r("Zc"),o=r.r("p"),s=r.r("yJ"),n=r.r("Ih"),c=r.r("tr"),d=o.UI.packet,p=class{constructor(){this.packet=[],this.setAccTitle=o.SV,this.getAccTitle=o.iN,this.setDiagramTitle=o.ke,this.getDiagramTitle=o.ab,this.getAccDescription=o.m7,this.setAccDescription=o.EI}static{(0,n.K)(this,"PacketDB")}getConfig(){let t=(0,l.$t)({...d,...(0,o.zj)().packet});return t.showBits&&(t.paddingY+=10),t}getPacket(){return this.packet}pushWord(t){t.length>0&&this.packet.push(t)}clear(){(0,o.IU)(),this.packet=[]}},h=(0,n.K)((t,e)=>{(0,a.S)(t,e);let r=-1,i=[],l=1,{bitsPerRow:o}=e.getConfig();for(let{start:a,end:n,bits:c,label:d}of t.blocks){if(void 0!==a&&void 0!==n&&n<a)throw Error(`Packet block ${a} - ${n} is invalid. End must be greater than start.`);if((a??=r+1)!==r+1)throw Error(`Packet block ${a} - ${n??a} is not contiguous. It should start from ${r+1}.`);if(0===c)throw Error(`Packet block ${a} is invalid. Cannot have a zero bit field.`);for(n??=a+(c??1)-1,c??=n-a+1,r=n,s.R.debug(`Packet block ${a} - ${r} with label ${d}`);i.length<=o+1&&e.getPacket().length<1e4;){let[t,r]=k({start:a,end:n,bits:c,label:d},l,o);if(i.push(t),t.end+1===l*o&&(e.pushWord(i),i=[],l++),!r)break;({start:a,end:n,bits:c,label:d}=r)}}e.pushWord(i)},"populate"),k=(0,n.K)((t,e,r)=>{if(void 0===t.start)throw Error("start should have been set during first phase");if(void 0===t.end)throw Error("end should have been set during first phase");if(t.start>t.end)throw Error(`Block start ${t.start} is greater than block end ${t.end}.`);if(t.end+1<=e*r)return[t,void 0];let a=e*r-1,i=e*r;return[{start:t.start,end:a,label:t.label,bits:a-t.start},{start:i,end:t.end,label:t.label,bits:t.end-i}]},"getNextFittingBlock"),b={parser:{yy:void 0},parse:(0,n.K)(async t=>{let e=await (0,c.qg)("packet",t),r=b.parser?.yy;if(!(r instanceof p))throw Error("parser.parser?.yy was not a PacketDB. This is due to a bug within Mermaid, please report this issue at https://github.com/mermaid-js/mermaid/issues.");s.R.debug(e),h(e,r)},"parse")},f=(0,n.K)((t,e,r,a)=>{let l=a.db,s=l.getConfig(),{rowHeight:n,paddingY:c,bitWidth:d,bitsPerRow:p}=s,h=l.getPacket(),k=l.getDiagramTitle(),b=n+c,f=b*(h.length+1)-(k?0:n),u=d*p+2,$=(0,i.D)(e);for(let[t,e]of($.attr("viewBox",`0 0 ${u} ${f}`),(0,o.a$)($,f,u,s.useMaxWidth),h.entries()))g($,e,t,s);$.append("text").text(k).attr("x",u/2).attr("y",f-b/2).attr("dominant-baseline","middle").attr("text-anchor","middle").attr("class","packetTitle")},"draw"),g=(0,n.K)((t,e,r,{rowHeight:a,paddingX:i,paddingY:l,bitWidth:o,bitsPerRow:s,showBits:n,bitOrder:c})=>{let d=t.append("g"),p=r*(a+l)+l,h="descending"===c;for(let t of e){let e=t.end-t.start+1,r=t.start%s,l=(h?s-r-e:r)*o+1,c=e*o-i;if(d.append("rect").attr("x",l).attr("y",p).attr("width",c).attr("height",a).attr("class","packetBlock"),d.append("text").attr("x",l+c/2).attr("y",p+a/2).attr("class","packetLabel").attr("dominant-baseline","middle").attr("text-anchor","middle").text(t.label),!n)continue;let[k,b]=h?[t.end,t.start]:[t.start,t.end],f=1===e,g=p-2;d.append("text").attr("x",l+(f?c/2:0)).attr("y",g).attr("class","packetByte start").attr("dominant-baseline","auto").attr("text-anchor",f?"middle":"start").text(k),f||d.append("text").attr("x",l+c).attr("y",g).attr("class","packetByte end").attr("dominant-baseline","auto").attr("text-anchor","end").text(b)}},"drawWord"),u={byteFontSize:"10px",startByteColor:"black",endByteColor:"black",labelColor:"black",labelFontSize:"12px",titleColor:"black",titleFontSize:"14px",blockStrokeColor:"black",blockStrokeWidth:"1",blockFillColor:"#efefef"},$=(0,n.K)(({packet:t}={})=>{let e=(0,l.$t)(u,t);return`
	.packetByte {
		font-size: ${e.byteFontSize};
	}
	.packetByte.start {
		fill: ${e.startByteColor};
	}
	.packetByte.end {
		fill: ${e.endByteColor};
	}
	.packetLabel {
		fill: ${e.labelColor};
		font-size: ${e.labelFontSize};
	}
	.packetTitle {
		fill: ${e.titleColor};
		font-size: ${e.titleFontSize};
	}
	.packetBlock {
		stroke: ${e.blockStrokeColor};
		stroke-width: ${e.blockStrokeWidth};
		fill: ${e.blockFillColor};
	}
	`},"styles");r.d(e,{},{diagram:{parser:b,get db(){return new p},renderer:{draw:f},styles:$}})}}]);