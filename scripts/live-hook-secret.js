require('dotenv').config();
const c = require('crypto');
console.log(c.createHash('sha256').update('live-hook:' + (process.env.JWT_SECRET || 'xuanjian')).digest('hex').slice(0, 32));
