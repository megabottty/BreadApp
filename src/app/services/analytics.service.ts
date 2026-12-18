import { Injectable } from '@angular/core';
import { Order, CalculatedRecipe } from '../logic/bakers-math';
import { orderProfit } from '../logic/order-profit';

export interface RevenueMetric {
  date: string;
  /** Sales, not counting sales tax. */
  revenue: number;
  /** Ingredient cost + card processing cost. */
  cost: number;
  profit: number;
  orderCount: number;
  salesTax: number;
  ingredientCost: number;
  cardCost: number;
}

export interface CategoryMetric {
  name: string;
  revenue: number;
  count: number;
}

@Injectable({
  providedIn: 'root'
})
export class AnalyticsService {
  /**
   * Generates daily revenue, cost, and profit metrics for a given date range.
   */
  getDailyMetrics(orders: Order[], recipes: CalculatedRecipe[], days: number = 30): RevenueMetric[] {
    const metrics: Record<string, RevenueMetric> = {};
    const today = new Date();

    // Initialize the last X days with zeros to ensure a continuous line
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      metrics[dateStr] = { date: dateStr, revenue: 0, cost: 0, profit: 0, orderCount: 0, salesTax: 0, ingredientCost: 0, cardCost: 0 };
    }

    orders.forEach(order => {
      if (order.status === 'CANCELLED') return;
      // Use createdAt for completed/historical data or pickupDate for future projections
      const datePart = order.createdAt ? order.createdAt.split('T')[0] : (order.pickupDate ? order.pickupDate.split('T')[0] : null);
      const day = datePart ? metrics[datePart] : undefined;
      if (!day) return;
      const result = orderProfit(order, recipes);
      day.revenue += result.sales;
      day.salesTax += result.salesTax;
      day.ingredientCost += result.ingredientCost;
      day.cardCost += result.cardCost;
      day.cost += result.ingredientCost + result.cardCost;
      day.profit = day.revenue - day.cost;
      day.orderCount += 1;
    });

    return Object.values(metrics).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Aggregates sales by product/category.
   */
  getProductPerformance(orders: Order[]): CategoryMetric[] {
    const productMap: Record<string, CategoryMetric> = {};

    orders.forEach(order => {
      order.items.forEach(item => {
        if (!productMap[item.name]) {
          productMap[item.name] = { name: item.name, revenue: 0, count: 0 };
        }
        productMap[item.name].revenue += (order.totalPrice / order.items.length); // Approximation if no per-item price in order
        productMap[item.name].count += item.quantity;
      });
    });

    return Object.values(productMap).sort((a, b) => b.revenue - a.revenue);
  }

  /**
   * Analyzes order sources (Online, Phone, Walk-in).
   */
  getOrderSourceDistribution(orders: Order[]): { name: string, value: number }[] {
    const sources: Record<string, number> = { 'ONLINE': 0, 'PHONE': 0, 'WALK_IN': 0 };

    orders.forEach(order => {
      const source = order.orderSource || 'ONLINE';
      sources[source] = (sources[source] || 0) + 1;
    });

    return Object.entries(sources).map(([name, value]) => ({ name, value }));
  }

  /**
   * Calculates average order value (AOV) over time.
   */
  getAOVMetric(orders: Order[]): number {
    if (orders.length === 0) return 0;
    const totalRevenue = orders.reduce((sum, o) => sum + o.totalPrice, 0);
    return totalRevenue / orders.length;
  }
}
