// 64x64 跳跃小兔子有符号距离场（SDF）：128 表示精确轮廓边界，<128 为内部，>128 为外部，范围 [-12, +12] 网格单位。
const MASK_SIZE = 64;
const SDF_RANGE = 12;
const BUNNY_SDF_B64 =
    "////////////+PDq5N/a19XQzcvKysrKysrLzdDU1dfa3+Hk6O3y9vv/////////////////////////////////////////+PDp4dvV0M3Lx8PAv7+/v7+/wMPHysvN0NXX2t/k6O3y9vv/////////////////////////////////////+fDp4drSzMfDwL25trW1tbW1tba5vb/Aw8fLzdDV2t/k6O3y+f//////////////////////////////////+/Lq4drSy8S9uba1r6uqqqqqqqqrr7W1trm9wMPHzNDV2t/k6vD2+/////////////////////////////////bt5NvSy8S8ta+rqqahn5+fn5+foaaqqquvtba5vcPHzNDV2+Ho7fL5//////////////////////////////vy6N/VzMS8ta2moZ+el5WVlZWVlZeen5+hpqqrr7W5vcPHzNLa3+Tq8Pj////////////////////////////27eTa0Me9ta2mnpeVlY+KioqKioqPlZWVl56foaarr7W5vcTL0NXb4enw+P/////////////////////////88ujf1czDua+mnpePioqKgICAgICAioqKio+VlZeeoaarr7W8w8fM0trh6fD4////////////////////////+e7k2tDHvbWroZePioCAgICAgICAgICAgICKioqPlZeeoaattbm9xMvS2uHp8Pj8//////////////////////bs4dfNw7mvpp6VioCAgIB1dXV1dXWAgICAgICAioqPlZeepquvtbzEy9La4enu8vb5/P/////////////////16uDVy8C2q6GXj4qAgHV1cGpqampwdXV1dYCAgICAioqPl56hpq21vMTL0trh5Ojs7vL2+///////////////9Orf1Mq/taqflYqAgHVwamhhYGBhaGpqanB1dXWAgICAio+Vl56mrbW8xMvS19rf4eTo7fL2+/////////////Tq39TKv7Wqn5WKgIB1cGhhWVVVWV5gYGFoampwdXWAgICKio+XnqattbzEy83Q1dfa3+To7fL5///////////16uDVy8C2q6GXj4qAgHVwaGFZUFBUVVVZXmBhaGpwdXWAgICKj5eepq21vMDDx8vN0NXa3+Tq8Pj////////78urh183Dua+mnpePioCAdXBoXlRJSUpKUFRVWV5haGpwdYCAgIqPl56mrbW2ub3Aw8fM0NXb4enw+P//////9u3k29LLxLy1raael4+KgIB1amBVSkBAQkZJSlBUWV5haHB1dYCAio+Xnqaqq6+1trm9w8fM0trh6fD4/////PLo39XMxLy1raael4+KgICAdWpgVUpANTg8P0JGSlBUWWFoanB1gICKj5een6Gmqquvtbm9xMvS2uHp8Pj///nu5NrQx721raael4+KgICAdXBoXlRJPzQvMjQ4PEJGSlJZXmFocHWAgIqPlZWXnp+hpquvtbzEy9La4enw///27OHXzcO5r6ael4+KgIB1dXBoYVlQRjw1ODw/QEBAQkZKUFRZYWhwdYCAioqKj5WVl56hpq21vMTL0trh6v//9erg1cvAtquhl4+KgIB1cGpoYVlSSkJAQEJGSUpKSkpQVFVVVFlhaHB1gICAgIqKio+Vl56mrbW8xMvS2+T///Tq39TKv7Wqn5WKgIB1cGhhXllSSkpKSkpKUFRVVVVVWV5gYF5ZWWFocHWAgICAgICKio+XnqattbzEzNXf///06t/Uyr+1qp+VioCAdWpoYWBeWVVVVVVVVVleYGBgYGFoampoYVlZYWhwdXV1gICAgICKj5eepq21vcfQ2v//9Orf1Mq/taqflYqAgHV1cGpqaGFgYGBgYGBhaGpqampqcHV1cGhhWVlhaGpqcHV1dYCAgIqPl56mr7nDzNX///Xq4NXLwLaroZePioCAgHV1dXBqampqampqanB1dXV1dXWAgHVwaF5UWV5gYWhqanB1dYCAio+Xoau1vcfQ///27OHXzcO5r6ael4+KgICAgIB1dXV1dXV1dXV1gICAgICAgICAdWpgVVBUVVleYGFoanB1gICKlZ6mr7nDzf//+e7k2tDHvbWtpp6Xj4qKgICAgICAgICAgICAgICAgICAgICAdXBoXlRJSUpQVFVZXmFqdYCAio+Xoau2wMv///jw6N/VzMS8ta2mnpeVj4qKioCAgICAgICAgICKioqKgIB1dXBoYVlQRj9CRklKUFReaHB1gICKlZ+qtb3H//nw6eHa0svEvLWvq6ahnpeVlY+KioqKioqKioqKj5WPioCAdWpoYVlSSkI4ODw/QkZQWWFqdYCAipWepq+5w/vy6uHa0svEvLWtpqGel5WXnp6XlZWVlZWVj4qKioqKioCAdXBoXllSSkM7My8yNDhCSlVganWAgIqPl6GrtsD27eTb0svEvLWtpp6XlY+Kj5WVl56XlY+KioqAgICAgIqAgHVqYVlQSkM7NC0oKis0P0lUXmhwdYCAipWfqrW/8ujf1czEvLWtpp6Xj4qKgIqKio+Vj4qKgICAgICAgICAgIB1amBVSkI7NC0vMjQ1ODxGUFlhanWAgIqVn6q1v+7k2tDHvbWtpp6Xj4qAgICAgICKioqAgICAgHV1dXV1gIB1cGheVEk/NC0zODw/QEJGSlReaHB1gICKlZ+qtb/s4dfNw7mvpp6Xj4qAgIB1gICAgICAgIB1dXVwampqcHV1cGhhWVBGPDI0O0JGSUpKUFRZYWp1gICKj5ehq7bA6uDVy8C2q6GXj4qAgHV1cHV1gICAgHV1cGpqaGFgYWhqamhhWVJKQjg0O0NKUFRVVVleYWhwdYCAipWepq+5w+rf1Mq/taqflYqAgHVwamhqcHWAdXVwamhhYF5ZVVleYGBeWVJKQzszO0NKUlleYGBhaGpwdYCAio+Xoau1vcfq39TKv7Wqn5WKgIB1amFeYWhwdXBqaGFeWVVUUEpQVFVVVFBKQzs1OEJKUllhaGpqanB1dYCAio+XnqavucPM6t/Uyr+1qp+VioCAdWpoYVlhaGpoYV5ZVFBKSUZCRklKSklGQkBAQD9GUFlhaHB1dXV1gICAio+Xnqattb3H0Orf1Mq/taqflYqAgHV1cGhhWV5gXllUUEpGQj88ODxCRklKSkpKSkpJSVReaHB1gICAgICAio+XnqattbzEzNXq4NXLwLaroZePioCAgHVwaF5UVVRQSkZCPDg4PEJGSlBUVVVVVVVVVFBVYGp1gICAgICKio+XnqattbzEy9Lb7OHXzcO5r6ael4+KgICAdWpgVUpJRkI8ODg8QkZKUFRZXmBgYGBgYF5ZVV5ocHWAgICAioqPl56mr7nDy9La4erh2tDHvbWtpp6Xj4qAgHVqYFVKQDw4NDtCRkpQVFleYWhqampqampoYWBeYWhwdXV1gICAio+Xoau1vcfQ2uTk29LLxLy1raael4+KgIB1amBVSkA1ODxDSlBUWV5haGpwdXV1dXV1cGpqaGFhaGpqcHWAgICKlZ6mr7nDzdfh39XMxLy1raael4+KgIB1cGheVEk/P0JGSlJZXmFoanB1dYCAgICAgHV1dXBqaGFgYWhwdYCAio+Xoau2wMvV4NrQx721raael4+KgIB1cGhhWVBGRklKUFRZYWhqcHV1gICAgICAgICAgIB1dXBqamhhaHB1gICKlZ+qtb/K1N/VzMO5r6ael4+KgIB1cGhhWVJKSlBUVVleYWhwdXWAgICAioqKioqKgICAgIB1dXVwampqdYCAipWfqrW/ytTf0Me9tauhl4+KgIB1cGhhWVJKUFRZXmBhaGpwdYCAgICKio+VlZWVj4qKioCAgICAdXV1dXWAgIqVn6q1v8rU38zDua+mnpWKgIB1cGhhWVJKUlleYWhqanB1dYCAgIqKj5WXnp+fnpeVlY+KioCAgICAgICAgIqPl6GrtsDL1eDHvbWroZePioCAdWphWVJKUllhaGpwdXV1gICAioqPlZeeoaaqqqahn56XlY+KioqAgICAgIqPl56mr7nDzdfhw7mvpp6VioCAdXBoXlRKUllhaHB1dYCAgICAio+Vl56hpquvtbWvq6qmoZ6XlZWPioqKioqPl56mrbW9x9Da5MC2q6GXj4qAgHVqYVlQUllhaHB1gICAgICKio+XnqGmq6+1ub29uba1r6umoZ+el5WVlZWVl56mrbW8xMzV3+i/taqflYqAgHVwaF5UVFlhaHB1gICAioqKj5WXnqarr7W5vcPHx8PAvbm1r6uqpqGfn5+fn6GmrbW8xMvS2+Ttv7Wqn5WKgIB1amFZWV5haHB1gICKio+VlZeeoaattbm9w8fM0NDNy8fDvbm2ta+rqqqqqqqrr7W8xMvS2uHq8r+1qp+VioCAdWpgYGFoanB1gICKj5WXnp+hpquvtbzDx8zQ1dra19XQzMfDwL25trW1tbW1trm9xMvS2uHp8Pm/taqflYqAgHVqampqcHV1gICKj5eeoaaqq6+1ub3Ey9DV2t/k5OHf2tXQzcvHw8C/v7+/v8DDx8zS2uHp8Pj/v7Wqn5WKgIB1dXV1dXWAgICKj5eepquvtba5vcPHzNLa3+To7e7s6OTf2tfV0M3LysrKysrLzdDV2+Hp8Pj//8C2q6GXj4qAgICAgICAgICKj5eepq21ub3Aw8fM0NXb4ejt8vb59vLt6OTh39rX1dTU1NTU1dfa3+Tq8Pj////Dua+mnpePioCAgICAgIqKj5eepq21vMPHy83Q1drf5Orw9vv////79vLu7Ojk4eDf39/f3+Dh5Ojt8vn/////x721raael4+KioqKioqPlZeepq21vMTL0NXX2t/k6O3y+f/////////8+fby7uzq6urq6urq7O7y9vv//////8zEvLWtpp6XlZWVlZWVl56hpq21vMTL0trf4eTo7fL2+////////////////Pn29fT09PT09fb5/P/////////Sy8S8ta2moZ+fn5+fn6Gmq6+1vMTL0trh6Ozu8vb7////////////////////////////////////////////2tLLxLy1r6uqqqqqqqqrr7W5vcTL0trh6fD2+fz//////////////////////////////////////////////+Ha0svEvbm2tbW1tbW1trm9w8fM0trh6fD4///////////////////////////////////////////////////p4drSzMfDwL+/v7+/v8DDx8zQ1dvh6fD4////////////////////////////////////////////////////8Onh29XQzcvKysrKysrLzdDV2t/k6vD4/////////////////////////////////////////////////////w==";

let cachedSdf: Uint8Array | null = null;

function getBunnySdf(): Uint8Array {
    if (cachedSdf) return cachedSdf;
    const raw = atob(BUNNY_SDF_B64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    cachedSdf = bytes;
    return bytes;
}

/** 采样归一化坐标 nx, ny ∈ [-1, 1] 对应的有符号距离（0 为兔子轮廓线，<0 在内部，>0 在外部）。 */
export function sampleBunnySdf(nx: number, ny: number): number {
    if (nx < -1 || nx > 1 || ny < -1 || ny > 1) return SDF_RANGE;
    const sdf = getBunnySdf();
    const gx = (nx + 1) * 0.5 * (MASK_SIZE - 1);
    const gy = (ny + 1) * 0.5 * (MASK_SIZE - 1);
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = Math.min(MASK_SIZE - 1, x0 + 1);
    const y1 = Math.min(MASK_SIZE - 1, y0 + 1);
    const fx = gx - x0;
    const fy = gy - y0;
    const v00 = sdf[y0 * MASK_SIZE + x0];
    const v10 = sdf[y0 * MASK_SIZE + x1];
    const v01 = sdf[y1 * MASK_SIZE + x0];
    const v11 = sdf[y1 * MASK_SIZE + x1];
    const top = v00 + (v10 - v00) * fx;
    const bot = v01 + (v11 - v01) * fx;
    return ((top + (bot - top) * fy) / 255 - 0.5) * 2 * SDF_RANGE;
}
