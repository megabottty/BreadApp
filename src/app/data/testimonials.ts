/**
 * Real reviews customers left for The Daily Dough on Google Maps, quoted word
 * for word (cut only at sentence ends where Google truncated them), credited by
 * first name + last initial. Never invent or edit these.
 */
export interface Testimonial {
  quote: string;
  name: string;
  source: 'Google';
}

export const TESTIMONIALS: readonly Testimonial[] = [
  { name: 'Rachael B.', source: 'Google', quote: 'High quality bread! Not only are these loaves tasty, they are beautifully decorated. I’ve tried their focaccia, sourdough, and a couple other baked goods and everything has been amazing.' },
  { name: 'Ire N.', source: 'Google', quote: 'I go to The Daily Dough to get sourdough bread and usually end up leaving with a few extra treats. The bread has an amazing crust with a soft, flavorful center, and you can tell everything is made with care.' },
  { name: 'Michael B.', source: 'Google', quote: 'This is some of the best bread I have ever had. I tried the chocolate, chocolate chip bread, and the flavor and texture were so good I couldn’t stop eating it.' },
  { name: 'Whitney L.', source: 'Google', quote: 'Megan’s sour dough is delicious. Good luck if it lasts you past the first day. I recommend buying a few extra just to keep on reserve because your first loaf will be eaten so fast.' },
  { name: 'Tori D.', source: 'Google', quote: 'Superb sourdough! These loaves are gorgeous, and they taste even better than they look, if you can believe that’s possible.' },
  { name: 'Kallie G.', source: 'Google', quote: 'Yum yum and yummm! I have become a weekly customer of The Daily Dough. Megan does a great job and I love supporting her instead of just going to a grocery store for a loaf of bread.' },
  { name: 'Serena D.', source: 'Google', quote: 'This soft rosemary garlic sourdough loaf smelled so good I pinched an end off, it was delicious plain.' },
  { name: 'Audrey M.', source: 'Google', quote: 'Super high quality sourdough! Seriously this is so tasty. Very well made and easy to finish within a day.' },
  { name: 'Ivette G.', source: 'Google', quote: 'Amazing, amazing, amazing! Simple, fresh ingredients, and everything tastes incredible.' },
  { name: 'Zia H.', source: 'Google', quote: 'Couldn’t take a picture of the sourdough breads quick enough! They were that good!' },
  { name: 'Gustavo A.', source: 'Google', quote: 'My wife and I visited Salt Lake City for a few days and were looking for high-quality sourdough bread when we came across Megan. We decided to place an order, and the bread was excellent.' },
  { name: 'Adrien D.', source: 'Google', quote: 'Incredibly delicious and beautiful artisan sourdough and rosemary sourdough! Highly recommend!' }
];
