// Единственная копия three.js для опыта — та, что внутри A-Frame (версии совпадают всегда).
const THREE = globalThis.AFRAME && globalThis.AFRAME.THREE;
if (!THREE) throw new Error('AFRAME.THREE не найден: A-Frame не загрузился');
export default THREE;
